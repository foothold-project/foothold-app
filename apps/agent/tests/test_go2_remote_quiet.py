"""Lease/remote-state boundary replay: fake SDK, no DDS or robot access."""
import math

import pytest

from foothold_agent.go2_direct.feedback import Feedback
from foothold_agent.go2_direct.remote import REMOTE_MOTION_STATES
from foothold_agent.go2_direct.server import DriveSession, ServerSink
from foothold_agent.go2_direct.sink import Go2Sink, QUIET_STOP_MAX_S, STOP_RETRY_S, ZERO
from foothold_agent.link.client import Client, Settings
from foothold_agent.link.session import MotionCommand
from test_go2_actions import send
from test_go2_direct import Clock, FakeSport
from test_go2_feedback import low, sport
from test_go2_posture import rig as posture_rig
from test_phone import physical_h
from test_go2_server_drive import rig


def sample(feedback, client, seq, *, dq=0., **values):
    feedback.lowstate(low(seq, dq=dq))
    feedback.sportmodestate(sport(seq, **values))
    return feedback.consume(client)


def idle_rig():
    now, normal, emergency = Clock(), FakeSport(), FakeSport()
    sink = Go2Sink(normal, emergency, now=now, offline_test_mode=True)
    feedback = Feedback('1234-5678', now=now)
    feedback.sink = sink
    session = DriveSession(feedback, now=now)
    client = Client(session, ServerSink(sink, session), Settings('ws://127.0.0.1/ws', 'fake-token'))
    client._emit(session.connect())
    return now, sink, session, client


@pytest.mark.parametrize('code', [0, *sorted(REMOTE_MOTION_STATES), 9999])
def test_no_lease_never_outputs_or_relatches_on_feedback(code, caplog):
    now, sink, session, client = idle_rig()
    generation = session.core.stop_gen
    for seq in range(1, 51):
        now.value += .05
        sample(session.feedback, client, seq, error_code=code, dq=.155)
        client._emit(session.tick())
        sink.drain()
        sink.check_watchdog()
        session.feedback.telemetry()
    assert not sink.client.calls and not sink.emergency_client.calls
    assert session.core.stop_gen == generation
    assert caplog.text.count('조용히 시작') == 1
    assert caplog.text.count('리모컨 상태값') == int(code in REMOTE_MOTION_STATES)


@pytest.mark.parametrize('code', sorted(REMOTE_MOTION_STATES))
def test_remote_state_alone_is_not_handset_use(code):
    # 팀장 12/04 13:08: 상태값 1001 · 1002 · 2006 만으로는 리모컨 조종이라 하지 않는다 (막대 · 키 활동만).
    # 걷기 자세가 아닌 표본 (mode 2 · progress) 이라 비영 Move 는 여전히 없고, 잠금 · 표본 손실도 없다.
    now, sink, normal, emergency, session, client, _, frame = rig()
    normal.calls.clear()
    emergency.calls.clear()
    generation = session.core.stop_gen
    for seq in range(100, 125):
        now.value += .05
        assert not sample(session.feedback, client, seq, error_code=code, progress=.5, mode=2)
        assert session.feedback.healthy()
        frame('cmd', seq=seq, lease_id='fake-lease', axes=[1.5, 0., 0.])
        sink.drain()
        sink.check_watchdog()
    assert not [v for name, v in normal.calls if name == 'Move' and v != ZERO] and not emergency.calls
    assert not sink.latched and not session.core.latch
    assert session.core.stop_gen == generation and session.lease_confirmed
    assert not any(d['label'].startswith('리모컨') for d in session._state()['devices_changed'])
    assert session.feedback.telemetry()['status_code'] == dict(
        raw=code, level='ACCEPTED', reason='REMOTE_MOTION_STATE')


@pytest.mark.parametrize('owned', [False, True])
@pytest.mark.parametrize('emergency', [False, True])
def test_explicit_stop_dominates_remote_state_and_quiet_without_lease(owned, emergency):
    if owned:
        _, sink, _, _, session, client, _, _ = rig()
    else:
        _, sink, session, client = idle_rig()
    sample(session.feedback, client, 100, error_code=1002)
    sink.client.calls.clear()
    sink.emergency_client.calls.clear()
    if emergency:
        sink.emergency_stop()
    else:
        client._emit(session.receive(dict(t='stop', cause='user_stop')))
        sink.check_watchdog()
    sink.drain()
    assert ('StopMove', ()) in sink.emergency_client.calls
    assert ('StopMove', ()) in sink.client.calls


@pytest.mark.parametrize('release', ['lease', 'disconnect', 'transport_closed'])
def test_release_stops_once_per_existing_lane_then_confirmation_is_sticky(release):
    now, sink, normal, emergency, session, client, _, frame = rig()
    normal.calls.clear()
    emergency.calls.clear()
    if release == 'lease':
        frame('lease', lease_id=None, holder_type=None)
    elif release == 'disconnect':
        client._emit(session.disconnect())
    else:
        client._emit(session.transport_closed(1006, retry=True))
    sink.check_watchdog()
    sink.drain()
    # 소켓 끊김 · 닫힘은 Move(0) 만 (걸음 모드 유지 · mai 12/01 03:30). lease 하강은 지금처럼 StopMove 까지
    expected = [('Move', ZERO), ('StopMove', ())] if release == 'lease' else [('Move', ZERO)]
    assert normal.calls == emergency.calls == expected
    sample(session.feedback, client, 100)
    sink.check_watchdog()
    sink.drain()
    for seq in range(101, 145):
        now.value += .05
        # Exercise #479 motion/noise/staleness and fresh Core STOP generations.
        if seq % 3 and release == 'lease':
            sample(session.feedback, client, seq, dq=.155, velocity=(.4, 0., 0.))
        elif seq % 3:   # LINK-CHAIN L3: 링크 갈래는 Move(0) 을 먹고 선 로봇 (계속 움직이는 갈래는 test_go2_link_loss_gait)
            sample(session.feedback, client, seq)
        client._emit(session.tick())
        sink.apply(MotionCommand('stop', stop_generation=seq), source='server', operator_stop=False)
        sink.drain()
        sink.check_watchdog()
    if release in ('disconnect', 'transport_closed'):   # LINK-CHAIN L3: 소켓 닫힘도 같은 조종권자면 안 잠근 서기
        # 안 잠근 서기 (mai 12/01 03:51 C): 정지 실측 확인은 잠금 길만이라, 비상 길 Move(0) 는 조용히 창 (1 s) 안에서만 되풀이
        # LINK-CHAIN L3 · L4: Core 가 잠기지 않으므로 이 시험이 직접 넣는 새 세대 정지마다 정상 길도 Move(0) 로 선다.
        assert set(normal.calls) == set(expected)
        assert set(emergency.calls) == set(expected)
        assert len(emergency.calls) <= QUIET_STOP_MAX_S / STOP_RETRY_S + 1
    else:
        assert normal.calls == emergency.calls == expected


@pytest.mark.parametrize('failure', [3104, 3102, 'exception'])
def test_release_unconfirmed_retries_only_within_one_deadline_then_new_lease_restores_policy(failure):
    now, sink, normal, emergency, session, client, _, frame = rig()
    attempts = []
    def stop():
        attempts.append(now())
        if failure == 'exception':
            raise TimeoutError('fake send failure')
        return failure
    normal.StopMove = emergency.StopMove = stop
    frame('lease', lease_id=None, holder_type=None)
    started = now()
    for _ in range(30):
        client._emit(session.tick())
        sink.check_watchdog()
        sink.drain()
        now.value += .21
    assert len(attempts) == 10
    assert all(0 <= stamp-started < QUIET_STOP_MAX_S for stamp in attempts)
    assert sink.error is None
    normal.StopMove = emergency.StopMove = lambda: attempts.append(now()) or 0
    client._emit(session.connect())  # expired transport needs the ordinary handshake
    frame('lease', lease_id='new', holder_type='USER')
    sink.check_watchdog()
    sink.drain()
    assert len(attempts) > 10


def test_unknown_owned_state_retains_existing_error_lock_and_stop():
    _, sink, _, _, session, client, _, _ = rig()
    assert not sample(session.feedback, client, 100, error_code=9999)
    client._emit(session.feedback_lost())
    sink.check_watchdog()
    assert sink.latched and session.core.latch
    assert session.feedback.telemetry()['status_code']['level'] == 'ERROR'
    # 12/06 17:44 Codex 3 차 막음 4: feedback_lost 는 사람 입력이 아니라 잠금만 · 자체 SDK StopMove 없음
    assert ('StopMove', ()) not in sink.emergency_client.calls


def test_health_reads_new_dds_receipts_without_refreshing_core_or_requiring_consume():
    now, _, session, client = idle_rig()
    sample(session.feedback, client, 1)
    sequence = session.core.state_seq
    for seq, code, healthy in ((2, 0, True), (3, 9999, False), (4, 2010, True)):
        session.feedback.lowstate(low(seq))
        session.feedback.sportmodestate(sport(seq, error_code=code))
        assert session.feedback.healthy() is healthy
        assert session.core.state_seq == sequence
    now.value += .201
    assert not session.feedback.healthy()


def test_settled_sitting_confirms_stop_ref_before_new_lease_without_walk_permission():
    _, sink, session, client = idle_rig()
    client._emit(session.receive(dict(t='stop', cause='lease_take', stop_ref=42)))
    assert not sample(session.feedback, client, 1, mode=10)
    # 12/06 08:10 켜짐은 잠그지 않음: 넘김 (lease_take) 정지는 잠금이 아니라 stop_requested 거짓 · stop_ref 0 (예전엔 켜짐 잠금 덕에 참 · 42)
    assert not session.core.st['stop_requested'] and session._state()['stop_ref'] == 0 and session.core.out == (0., 0., 0.)
    client._emit(session.receive(dict(t='lease', lease_id='new', holder_type='USER')))
    assert session.lease_confirmed and session.core.controller == 'new'
    assert not session.feedback.posture_snapshot()['walkable']


@pytest.mark.parametrize('code', [0, 1002])
def test_settled_sitting_allows_only_risesit_to_recover(code):
    _, sink, normal, _, _, _, measured, frame = posture_rig(10)
    measured(10, error_code=code)
    calls = []
    normal.RiseSit = lambda: calls.append('RiseSit') or 0
    send(frame, 'RiseSit')
    sink.drain()
    assert calls == ['RiseSit'] and sink.actions.result['status'] == 'SUCCEEDED'


# Hello 는 팀장 12/01 00:09 부터 RiseSit 뒤에 한다 (test_go2_chain).
@pytest.mark.parametrize('action', ['RecoveryStand', 'StopMove'])
def test_sitting_still_rejects_other_existing_actions(action):
    _, sink, _, _, _, _, _, frame = posture_rig(10)
    send(frame, action)
    assert sink.actions.result['code'] == 'STANDING_REQUIRED'


def test_moving_sitting_rejects_risesit():
    _, sink, _, _, _, _, measured, frame = posture_rig(10)
    measured(10, velocity=(.1, 0., 0.))
    send(frame, 'RiseSit')
    assert sink.actions.result['code'] == 'MOVING'


@pytest.mark.parametrize('values', [dict(mode=10, progress=.5), dict(mode=5, body_height=.1)])
def test_unsettled_or_lying_posture_cannot_use_sitting_recovery(values):
    _, sink, _, _, _, _, measured, frame = posture_rig(10)
    measured(**values)
    send(frame, 'RiseSit')
    assert sink.actions.result['code'] == 'STANDING_REQUIRED'


def test_direct_phone_uses_the_same_quiet_release_and_explicit_stop_policy(physical_h):
    from foothold_agent.go2_direct.phone import Go2Hub, PhoneSink
    h = physical_h
    sink = Go2Sink(FakeSport(), FakeSport(), now=h.clock, offline_test_mode=True)
    feedback = Feedback('1234-5678', now=h.clock)
    feedback.sink = sink
    sink.posture_feedback = feedback.posture_snapshot  # live go2_direct.runtime binding
    adapter = PhoneSink(sink)
    hub = Go2Hub(h.verifier, adapter, feedback=feedback, policy_name='test', policy_version='1',
                 simulation=False, now=h.clock, wall=h.clock.wall)
    adapter.hub = h.hub = hub
    peer, _, _ = h.connect()
    sample(feedback, hub, 1, error_code=1002)
    sink.check_watchdog()
    sink.drain()
    assert not sink.client.calls and not sink.emergency_client.calls
    sample(feedback, hub, 2)
    assert h.take(peer)['ok']
    assert h.send(peer, 'lease.release')['ok']
    sink.check_watchdog()
    sink.drain()
    assert sink.client.calls == sink.emergency_client.calls == [('Move', ZERO), ('StopMove', ())]
    sample(feedback, hub, 3)
    sink.drain()
    sink.client.calls.clear()
    sink.emergency_client.calls.clear()
    for seq in range(4, 30):
        h.clock.t += .05
        sample(feedback, hub, seq, error_code=1002, dq=.155)
        hub.tick()
        sink.check_watchdog()
        sink.drain()
    assert not sink.client.calls and not sink.emergency_client.calls
    assert h.send(peer, 'stop')['ok']
    sink.check_watchdog()
    # 막대 · 키 입력 없이 순정 동작 상태 (1002) 만 보이면 리모컨 「쓰임」 이 아니다: 사람 STOP 은 지금처럼 몸 정지
    # (Codex 12/03 반려 P1 · cb6c8799b 기대로 돌아감)
    assert ('StopMove', ()) in sink.emergency_client.calls and sink.latched


def test_phone_runtime_remote_state_is_healthy_but_unknown_and_stale_feedback_still_stop(monkeypatch, physical_h):
    import asyncio
    import time
    from types import SimpleNamespace as NS
    from foothold_agent.go2_direct import runtime
    h = physical_h
    stop_calls, hubs = [], []
    normal, emergency = FakeSport(), FakeSport()

    class Channel:
        enabled, code, sequence = True, 0, 0
        def subscribe(self, feedback):
            self.feedback = feedback
            self.emit()
        def emit(self):
            if self.enabled and hasattr(self, 'feedback'):
                self.sequence += 1
                self.feedback.lowstate(low(self.sequence))
                self.feedback.sportmodestate(sport(self.sequence, error_code=self.code))
        def close(self):
            pass

    async def scenario():
        channel, stop = Channel(), asyncio.Event()
        class Phone:
            def __init__(self, hub, *args, **kwargs):
                hubs.append(hub)
                original = hub.stop
                def observed_stop(**values):
                    stop_calls.append(values)
                    return original(**values)
                hub.stop = observed_stop
            async def run(self):
                await stop.wait()
            async def close(self):
                pass
        config = NS(approval=NS(robot_serial='1234-5678', expires_at=time.time()+60),
                    phone=NS(host='127.0.0.1', port=0, policy_name='test', policy_version='1'),
                    verifier=h.verifier, link=None)
        monkeypatch.setattr(runtime.sdk, 'connect', lambda *args, **kwargs: (normal, emergency))
        task = asyncio.create_task(runtime.run(config, {}, stop=stop,
            channel_factory=lambda env: channel, server_factory=Phone))
        async def until(predicate):
            async with asyncio.timeout(2):
                while not predicate():
                    channel.emit()
                    await asyncio.sleep(.01)
                    if task.done():
                        task.result()
        try:
            await until(lambda: hubs and hubs[0].session.core.st is not None)
            assert not normal.calls and not emergency.calls  # startup has no lease
            channel.code = 1002
            await until(lambda: channel.feedback.telemetry()['error_code'] == 1002)
            for _ in range(5):
                channel.emit()
                await asyncio.sleep(.02)
            assert not stop_calls and channel.feedback.healthy()
            channel.code = 9999
            await until(lambda: len(stop_calls) == 1)
            channel.code = 0
            await until(channel.feedback.healthy)
            channel.enabled = False
            await until(lambda: len(stop_calls) == 2)
            assert not channel.feedback.healthy()
        finally:
            stop.set()
            await asyncio.wait_for(task, 3)
    asyncio.run(scenario())


@pytest.mark.parametrize('code', sorted(REMOTE_MOTION_STATES))
@pytest.mark.parametrize('rpy', [
    None, [None, 0., 0.], [0., None, 0.],
    [float('nan'), 0., 0.], [0., float('nan'), 0.],
    [1.3, 0., 0.], [0., -1.3, 0.],
    [math.pi/3, 0., 0.], [0., -math.pi/3, 0.],
])
def test_remote_state_keeps_tilt_and_attitude_failures_in_health_and_journal(code, rpy):
    now, _, session, client = idle_rig()
    message = low()
    message.imu_state.rpy = rpy
    session.feedback.lowstate(message)
    session.feedback.sportmodestate(sport(error_code=code, mode=2, progress=.5, body_height=.1))
    assert not session.feedback.consume(client)
    assert not session.feedback.healthy()
    assert Feedback.journal_readiness(now(), session.feedback.lock_evidence) == 'tilt'


@pytest.mark.parametrize('code', sorted(REMOTE_MOTION_STATES))
def test_remote_state_only_exempts_mode_error_height_progress_from_health_and_journal(code):
    now, _, session, client = idle_rig()
    sample(session.feedback, client, 1, error_code=code, mode=2, progress=None, body_height=None)
    assert session.feedback.healthy()
    assert Feedback.journal_readiness(now(), session.feedback.lock_evidence) == 'none'
    assert not session.feedback._last_ready
    now.value += .201
    assert not session.feedback.healthy()
    assert Feedback.journal_readiness(now(), session.feedback.lock_evidence) == 'low_stale,sport_stale'
    session.feedback.lowstate(low(2, sn=(9999, 9999)))
    assert not session.feedback.healthy()
    assert 'identity_conflict' in Feedback.journal_readiness(now(), session.feedback.lock_evidence)


@pytest.mark.parametrize('owned', [False, True])
@pytest.mark.parametrize('lane', ['server', 'phone'])
def test_remote_tilt_failure_reaches_live_runtime_stop_with_or_without_lease(
        lane, owned, monkeypatch, physical_h):
    import asyncio
    import time
    from types import SimpleNamespace as NS
    from foothold_agent.go2_direct import runtime, server
    h = physical_h
    # Ticket deadlines and the live runtime must share one monotonic clock.
    monkeypatch.setattr(h.verifier, 'now', time.monotonic)
    monkeypatch.setattr(h.verifier, 'anchor_mono', time.monotonic())
    observed, stop_calls = {}, []
    normal, emergency = FakeSport(), FakeSport()

    class Channel:
        sequence, roll = 0, 0.
        def subscribe(self, feedback):
            self.feedback = feedback
            self.emit()
        def emit(self):
            if hasattr(self, 'feedback'):
                self.sequence += 1
                message = low(self.sequence)
                message.imu_state.rpy = [self.roll, 0., 0.]
                self.feedback.lowstate(message)
                self.feedback.sportmodestate(sport(self.sequence, error_code=1002))
        def close(self):
            pass

    async def scenario():
        channel, stop = Channel(), asyncio.Event()
        original_hub = h.hub
        config = NS(approval=NS(robot_serial='1234-5678', expires_at=time.time()+60),
                    phone=NS(host='127.0.0.1', port=0, policy_name='test', policy_version='1'),
                    verifier=h.verifier, link=None)

        def observe(target, method):
            original = getattr(target, method)
            def called(**values):
                stop_calls.append(values)
                return original(**values)
            monkeypatch.setattr(target, method, called)

        class Phone:
            def __init__(self, hub, *args, **kwargs):
                observed['hub'], observed['session'] = hub, hub.session
                h.hub = hub
                observe(hub, 'stop')
            async def run(self):
                await stop.wait()
            async def close(self):
                pass

        class LocalClient(Client):
            def __init__(self, session, sink, settings):
                super().__init__(session, sink, settings)
                observed['client'], observed['session'] = self, session
                observe(session, 'feedback_lost')
            async def run(self):
                self._emit(self.session.connect())
                await stop.wait()

        monkeypatch.setattr(runtime.sdk, 'connect', lambda *args, **kwargs: (normal, emergency))
        if lane == 'phone':
            task = asyncio.create_task(runtime.run(config, {}, stop=stop,
                channel_factory=lambda env: channel, server_factory=Phone))
        else:
            config.link = Settings('ws://127.0.0.1/ws', 'fake-token')
            task = asyncio.create_task(server.run(config, {}, stop=stop,
                channel_factory=lambda env: channel, client_factory=LocalClient))

        async def until(predicate):
            async with asyncio.timeout(2):
                while not predicate():
                    channel.emit()
                    await asyncio.sleep(.005)
                    if task.done():
                        task.result()

        try:
            await until(lambda: 'session' in observed and observed['session'].core.st is not None)
            session = observed['session']
            assert channel.feedback.healthy() and not stop_calls
            if owned:
                if lane == 'phone':
                    peer, _, _ = h.connect()
                    assert h.take(peer)['ok']
                else:
                    observed['client']._emit(session.receive(dict(
                        t='lease', lease_id='fake-lease', holder_type='USER')))
            assert session.lease_confirmed is owned
            assert (session.lease_id is not None) is owned
            stop_calls.clear()  # lease.take performs its own ordinary STOP
            assert channel.feedback.healthy()
            generation = session.core.stop_gen
            channel.roll = 1.3
            await until(lambda: bool(stop_calls))
            assert len(stop_calls) == 1
            assert not channel.feedback.healthy()
            assert session.core.latch and session.core.stop_gen > generation
            assert Feedback.journal_readiness(time.monotonic(), channel.feedback.lock_evidence) == 'tilt'
        finally:
            stop.set()
            try:
                await asyncio.wait_for(task, 3)
            finally:
                h.hub = original_hub
    asyncio.run(scenario())


# ---- 2010 = 순정 Classic 상태값 (11/30 trace 조사): 리모컨 동작이 아니다 (mai 11/30 23:45) ----
# Go2 X 1.1.15 는 Classic 에 있는 동안 error_code 2010 을 낸다 (리모컨 START+RIGHT · 실행기 넘김 직후 100 -> 2010).
# 그 동안 앱 조종이 늘 막히면 안 된다. 1001 · 1002 · 2006 도 막대 · 키를 안 잡으면 막지 않는다 (팀장 12/04 13:08).

@pytest.mark.parametrize('code,blocked', [(2010, False), (1001, False), (1002, False), (2006, False)])
def test_factory_and_remote_states_do_not_block_app_drive_without_handset(code, blocked):
    now, sink, normal, emergency, session, client, _, frame = rig()
    normal.calls.clear()
    emergency.calls.clear()
    for seq in range(100, 125):
        now.value += .05
        ready = sample(session.feedback, client, seq, error_code=code)
        assert ready is not blocked
        assert session.feedback.healthy()
        assert session.feedback.posture_snapshot()['walkable'] is not blocked
        frame('cmd', seq=seq, lease_id='fake-lease', axes=[1.5, 0., 0.])
        sink.drain()
        sink.check_watchdog()
    moved = [v for name, v in normal.calls if name == 'Move' and v != ZERO]
    assert bool(moved) is not blocked, normal.calls
    assert not sink.latched and not session.core.latch
    assert session.feedback.telemetry()['status_code'] == dict(
        raw=code, level='ACCEPTED', reason='REMOTE_MOTION_STATE' if code in REMOTE_MOTION_STATES else None)


def test_lease_release_never_sends_stopmove_to_a_settled_lying_robot():
    """Go2 X 12/03 14:27:45: 풀기가 거절된 뒤 서버가 조종권을 놓자 조용히 풀어 주기가 엎드린 로봇 (mode 0 · 0.07 m)
    에 StopMove 를 보냈고 (code 0) 로봇이 0.33 m 로 일어섰다. 쉬는 자세는 정지 길 (_stop_output) 처럼 생략한다."""
    now, sink, normal, emergency, session, client, _, frame = rig()
    for seq in range(50, 54):
        now.value += .05
        sample(session.feedback, client, seq, mode=0, body_height=.07)
    assert sink._posture_sample()['state'] == 'LYING'
    normal.calls.clear()
    emergency.calls.clear()
    frame('lease', lease_id=None, holder_type=None)
    for seq in range(54, 64):   # 실기처럼 DDS 표본은 계속 온다 (멈춘 표본은 UNKNOWN 이라 기존 정지 길을 탄다)
        sample(session.feedback, client, seq, mode=0, body_height=.07)
        sink.check_watchdog()
        sink.drain()
        now.value += STOP_RETRY_S / 2
    assert ('StopMove', ()) not in normal.calls + emergency.calls
    assert ('Move', ZERO) not in normal.calls + emergency.calls


def test_settled_lying_1001_is_not_reported_as_handset_use():
    """Go2 X 12/03 22:52~23:05: 엎드려 1001 이 이어지는 동안 리모컨을 안 만졌는데 (wireless_remote 0) 장치 줄이
    「리모컨 동작 중이라 …」 로 나가 웹이 「리모컨으로 조종 중입니다」 를 띄웠다. 쉬는 자세의 상태값만으로는 리모컨이라
    말하지 않는다 (움직임은 그대로 막힘). 막대를 쥐면 다시 리모컨 줄이다."""
    now, sink, normal, emergency, session, client, _, frame = rig()
    normal.calls.clear()
    for seq in range(100, 125):
        now.value += .05
        sample(session.feedback, client, seq, error_code=1001, mode=0, body_height=.07)
        frame('cmd', seq=seq, lease_id='fake-lease', axes=[1.5, 0., 0.])
        sink.drain()
        sink.check_watchdog()
    assert sink._posture_sample()['state'] == 'LYING'
    assert not [v for name, v in normal.calls if name == 'Move' and v != ZERO]
    labels = [d['label'] for d in session._state()['devices_changed'] if d['key'] == 'go2-drive-input']
    assert not any(label.startswith('리모컨') for label in labels), labels
    message = low(125)
    message.wireless_remote = bytes(4) + __import__('struct').pack('<f', .8) + bytes(32)
    now.value += .05
    session.feedback.lowstate(message)
    session.feedback.sportmodestate(sport(125, error_code=1001, mode=0, body_height=.07))
    session.feedback.consume(client)
    labels = [d['label'] for d in session._state()['devices_changed'] if d['key'] == 'go2-drive-input']
    assert any(label.startswith('리모컨') for label in labels), labels


def test_remote_line_stays_while_rising_after_keys_released():
    """Codex 23:17 반려: 엎드린 1001 → L2+A → 키를 놓고 1002 로 일어나는 중 (낮은 몸 · 관절 움직임 → LYING · still 아님)
    0.65 초 뒤에도 웹 리모컨 안내 (go2-drive-input 「리모컨 …」) 가 남아야 한다. 가리는 것은 쉬는 1001 하나뿐."""
    now, sink, normal, emergency, session, client, _, frame = rig()
    for seq in range(100, 110):
        now.value += .05
        sample(session.feedback, client, seq, error_code=1001, mode=0, body_height=.07)
    for seq in range(110, 114):   # L2+A 키 누름
        now.value += .05
        message = low(seq)
        message.wireless_remote = bytes(2) + bytes([1 << 5, 1]) + bytes(36)
        session.feedback.lowstate(message)
        session.feedback.sportmodestate(sport(seq, error_code=1001, mode=0, body_height=.07))
        session.feedback.consume(client)
    for seq in range(114, 128):   # 키를 놓고 1002 로 일어나는 중 (0.7 초)
        now.value += .05
        sample(session.feedback, client, seq, dq=.6, error_code=1002, mode=0, body_height=.12)
    posture = sink._posture_sample()
    assert posture['state'] == 'LYING' and not posture['still'], posture
    # 키를 놓은 뒤 REMOTE_SHOW_S (3 초) 안은 「리모컨으로 조종 중」 줄이 남는다 (12/04: 막대 · 키 활동 기준)
    assert any(d['key'] == 'go2-remote-control' for d in session._state()['devices_changed'])


def test_1002_without_handset_keeps_app_keys_and_standup_open_until_sticks_move():
    """팀장 12/04 13:08: L2+A 로 선 뒤 1002 가 남아도 막대 · 키를 안 잡으면 앱 키보드 · 일어서기를 막지 않고
    「리모컨 조종 중」 도 안 띄운다. 막대를 움직이면 리모컨이 이기고 표시가 뜨며, 놓고 3 초 뒤 꺼진다."""
    import struct
    from foothold_agent.go2_direct.remote import REMOTE_SHOW_S
    now, sink, normal, emergency, session, client, _, frame = rig()
    normal.calls.clear()
    for seq in range(100, 125):
        now.value += .05
        sample(session.feedback, client, seq, error_code=1002)
        frame('cmd', seq=seq, lease_id='fake-lease', axes=[1.5, 0., 0.])
        sink.drain()
        sink.check_watchdog()
    assert [v for name, v in normal.calls if name == 'Move' and v != ZERO]
    assert sink.movement_reason() is None
    assert not sink.movement_trial_blocked('StandUp')
    rows = session._state()['devices_changed']
    assert not any(d['key'] == 'go2-remote-control' or d['label'].startswith('리모컨') for d in rows)
    # 막대를 움직이면 리모컨이 이긴다
    message = low(125)
    message.wireless_remote = bytes(4) + struct.pack('<f', .8) + bytes(32)
    now.value += .05
    session.feedback.lowstate(message)
    session.feedback.sportmodestate(sport(125, error_code=1002))
    session.feedback.consume(client)
    assert sink.movement_reason().startswith('리모컨')
    assert sink.movement_trial_blocked('StandUp')
    assert any(d['key'] == 'go2-remote-control' for d in session._state()['devices_changed'])
    # 놓은 뒤: 3 초 안은 표시가 남고, 지나면 꺼진다
    seq = 126
    def idle(dt):
        nonlocal seq
        end = now.value + dt
        while now.value < end:
            now.value += .05
            sample(session.feedback, client, seq, error_code=1002)
            seq += 1
    idle(REMOTE_SHOW_S - .3)
    assert any(d['key'] == 'go2-remote-control' for d in session._state()['devices_changed'])
    idle(.5)
    assert not any(d['key'] == 'go2-remote-control' for d in session._state()['devices_changed'])
    assert not (sink.movement_reason() or '').startswith('리모컨')

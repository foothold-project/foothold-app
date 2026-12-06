"""Server trial uses fake SDK only; no DDS import or robot network."""
import asyncio
import json
import builtins

import pytest

from foothold_agent.go2_direct.server import DriveSession, ServerSink
from foothold_agent.go2_direct.feedback import Feedback
from foothold_agent.go2_direct.sink import Go2Sink
from foothold_agent.go2_direct.config import Config
from foothold_agent.link.client import Client, Settings
from test_go2_direct import Clock, FakeSport, command
from test_go2_feedback import low, sport
from test_go2_runtime_config import env


def rig():
    now, normal, emergency = Clock(), FakeSport(), FakeSport()
    sink = Go2Sink(normal, emergency, now=now, offline_test_mode=True, phone_watchdog=True)
    feedback = Feedback('1234-5678', now=now)
    feedback.sink = sink
    session = DriveSession(feedback, now=now)
    client = Client(session, ServerSink(sink, session), Settings('ws://127.0.0.1/ws', 'fake-token'))
    client._emit(session.connect())
    sink.check_watchdog()  # live emergency worker services startup STOP before unlock
    sink.drain()
    count = 0
    def measured():
        nonlocal count
        count += 1
        feedback.lowstate(low(count))
        feedback.sportmodestate(sport(count))
        assert feedback.consume(client)
    def frame(t, **kw):
        client._emit(session.receive({'t': t, **kw}))
    measured()
    frame('lease', lease_id='fake-lease', holder_type='USER')
    frame('unlock', lease_id='fake-lease', stop_gen=session.core.stop_gen)
    measured()  # fresh physical resume feedback; SDK success is not evidence
    frame('cmd', lease_id='fake-lease', seq=0, axes=[0, 0, 0])
    sink.drain()
    return now, sink, normal, emergency, session, client, measured, frame


def hold_for(now, sink, session, measured, frame, axes, seconds=2., *, tick=.05):
    """Fresh operator frames, feedback and output on a deterministic clock."""
    for _ in range(round(seconds/tick)):
        now.value += tick
        measured()
        frame('cmd', lease_id='fake-lease', seq=session.last_seq+1, axes=list(axes))
        sink.drain()
        assert not sink.check_watchdog()
    return sink.client.calls[-1][1]


@pytest.mark.parametrize('axes,expected', [(list(value), value) for value in (
    (0.,0.,0.), (1.5,0.,0.), (-1.5,0.,0.), (0.,1.,0.), (0.,-1.,0.),
    (0.,0.,.5), (0.,0.,-.5), (1.5,0.,.5), (1.5,0.,-.5))])
def test_existing_server_command_to_sdk_alphabet(axes, expected):
    now, sink, normal, _, session, client, measured, frame = rig()
    frame('cmd', lease_id='fake-lease', seq=1, axes=axes)
    sink.drain()
    actual = hold_for(now, sink, session, measured, frame, axes)
    assert not sink.latched and actual == pytest.approx(expected)
    state = session._state()
    assert state['battery']['soc'] == 75 and state['speed'] == 0


def test_measure_vy_table_is_separate_exact_and_announced_in_hello():
    """측정 고정 옆 속도 넷 (mai 18:37) 은 일반 표와 따로. 총괄만인지는 서버가 가리고, 서버는 hello 의
    drive_features 를 본 에이전트에게만 보낸다 (Codex e099175c P2)."""
    from foothold_agent.go2_direct.sink import SERVER_ALLOWED, SERVER_MEASURE, server_velocity
    from apps.contracts.server_drive import MEASURE
    from apps.contracts import models as C
    assert SERVER_MEASURE == MEASURE == {(0., .1, 0.), (0., -.1, 0.), (0., .15, 0.), (0., -.15, 0.)}
    assert not SERVER_MEASURE & SERVER_ALLOWED
    assert all(server_velocity(list(v)) == v for v in SERVER_MEASURE)
    for bad in ([0, .12, 0], [.1, .1, 0], [0, .1, .5], [0, .2, 0]):
        with pytest.raises(ValueError):
            server_velocity(bad)
    _, _, _, _, session, _, _, _ = rig()
    hello = session.connect().messages[0]
    assert hello['t'] == 'hello' and hello['drive_features'] == ['measure_vy']
    assert C.AgentHello.model_validate(dict(hello, lease_id=None)).drive_features == ['measure_vy']  # rig lease is not a UUID


@pytest.mark.parametrize('vy', [.1, -.1, .15, -.15])
def test_measure_vy_reaches_sdk_move_unchanged_after_the_server_ramp(vy):
    now, sink, normal, _, session, client, measured, frame = rig()
    actual = hold_for(now, sink, session, measured, frame, [0, vy, 0], seconds=1.)
    assert not sink.latched and actual == (0., vy, 0.)   # 옆 0.5 m/s² 오름 (0.3 s 안) 뒤 정확히 그 값
    moves = [args for name, args in normal.calls if name == 'Move']
    assert all(abs(m[1]) <= abs(vy) and m[0] == 0 and m[2] == 0 for m in moves)


def test_approved_vertical_still_evidence_reports_server_stop_ref():
    _, sink, _, _, session, client, _, frame = rig()
    frame('stop', stop_ref=42)
    assert session._state()['stop_ref'] == 0
    session.feedback.lowstate(low(1000))
    session.feedback.sportmodestate(sport(1000, velocity=(0., 0., -.029)))
    assert session.feedback.consume(client)
    assert session._state()['stop_ref'] == 42
    assert sink.latched and session.core.latch


def test_ticks_cannot_refresh_point_three_second_input_deadline():
    now, sink, normal, emergency, session, client, measured, frame = rig()
    frame('cmd', lease_id='fake-lease', seq=1, axes=[1.5,0,0])
    for _ in range(6):
        now.value += .05
        client._emit(session.tick())
        sink.drain()
    now.value += .001
    before = list(emergency.calls)
    sink.check_watchdog()
    # 입력 끊김 (팀장 11/30 23:29): 잠그지 않고 속도만 0, 정지 출력은 정상 길이 낸다 (비상 길 · 잠금 없음)
    assert not sink.latched and sink.pending == (0,0,0) and emergency.calls == before
    sink.drain()
    # 링크 끊김 · 서버 침묵 · 입력 끊김은 Move(0) 만, StopMove 없음 (걸음 모드 유지 · mai 12/01 03:30)
    assert not sink.latched and normal.calls[-1] == ('Move',(0,0,0)) and ('StopMove',()) not in normal.calls[-2:]
    frame('cmd', lease_id='fake-lease', seq=2, axes=[1.5,0,0])
    sink.drain()
    # tick 은 기한을 되살리지 못하고, 세션 Core 는 손 뗌 한 번 전에는 0 이다
    assert not sink.latched and sink.pending == (0,0,0)
    assert [a for m, a in normal.calls if m == 'Move'][-1] == (0,0,0)


@pytest.mark.parametrize('reason', ['disconnect', 'transport_closed', 'stop', 'lease'])
def test_socket_stop_and_lease_loss_lock_before_next_input(reason):
    now, sink, normal, emergency, session, client, measured, frame = rig()
    frame('cmd', lease_id='fake-lease', seq=1, axes=[1.5,0,0])
    sink.drain()
    if reason == 'disconnect':
        client._emit(session.disconnect())
    elif reason == 'transport_closed':
        client._emit(session.transport_closed(1006, retry=True))
    elif reason == 'stop':
        frame('stop', stop_ref=42)
        assert session._state()['stop_ref'] == 0  # no recycled STOP measurement
    else:
        frame('lease', lease_id=None, holder_type=None)
    # 소켓 끊김의 sink 하강은 잠그지 않고 0 으로 선다 (mai 12/01 03:51 C). 다음 움직임은 손 뗌 뒤
    # LINK-CHAIN L3: 소켓 닫힘 (retry) 도 같은 조종권자면 잠그지 않는다
    assert (sink.latched or reason in ('disconnect', 'transport_closed')) and sink.pending == (0,0,0)
    assert sink.check_watchdog()
    # 소켓 끊김 · 닫힘은 Move(0) 만 (걸음 모드 유지 · mai 12/01 03:30). lease 하강도 사람 STOP 이 아니라 Move(0) 만
    # (Codex 12/06 4 차 막음 2). 원인 없는 옛 서버 STOP 은 사람 STOP 으로 보아 StopMove
    link = reason in ('disconnect', 'transport_closed', 'lease')
    assert emergency.calls[-1] == (('Move',(0,0,0)) if link else ('StopMove',()))
    assert (('StopMove',()) in emergency.calls) is not link
    frame('cmd', lease_id='fake-lease', seq=2, axes=[1.5,0,0])
    assert sink.pending == (0,0,0)


def test_stop_confirmation_requires_new_measurement_then_explicit_unlock_and_new_neutral():
    now, sink, normal, emergency, session, client, measured, frame = rig()
    frame('stop', stop_ref=42)
    assert session._state()['stop_ref'] == 0
    assert sink.check_watchdog()  # service the independent STOP lane before recovery
    frame('unlock', lease_id='fake-lease', stop_gen=session.core.stop_gen)
    assert sink.latched
    assert sink.check_watchdog()  # rejected resume republishes STOP too
    measured()
    assert session._state()['stop_ref'] == 42
    frame('unlock', lease_id='fake-lease', stop_gen=session.core.stop_gen)
    measured()
    frame('cmd', lease_id='fake-lease', seq=1, axes=[1.5,0,0])
    assert sink.pending == (0,0,0)
    measured()  # fresh body feedback, as in hold_for
    frame('cmd', lease_id='fake-lease', seq=2, axes=[0,0,0])
    frame('cmd', lease_id='fake-lease', seq=3, axes=[1.5,0,0])
    sink.drain()
    sink.drain()  # the first drain services the queued STOP before any motion
    assert hold_for(now, sink, session, measured, frame, [1.5,0,0]) == pytest.approx((1.5,0,0))


def test_stop_beats_held_joystick_until_unlock_and_neutral():
    # 11/26 실기: 화면 조종 막대로 걷는 중 STOP. 막대를 계속 쥐고 있어도 STOP 이 이기고,
    # 순정 동작이 남긴 _posture_stop_only 가 있어도 Move(0) 이 먼저 나가야 한다.
    now, sink, normal, emergency, session, client, measured, frame = rig()
    assert hold_for(now, sink, session, measured, frame, [1.5,0,0])[0] > 1.   # 걷는 중
    sink._posture_stop_only = True
    mark = len(normal.calls)
    frame('stop', stop_ref=7)
    for _ in range(20):   # 1 초 동안 막대를 앞으로 쥔 채
        now.value += .05
        measured()
        frame('cmd', lease_id='fake-lease', seq=session.last_seq+1, axes=[1.5,0,0])
        sink.drain(); sink.check_watchdog()
    after = normal.calls[mark:]
    assert after[:2] == [('Move', (0.,0.,0.)), ('StopMove', ())]
    assert all(v == (0.,0.,0.) for name, v in after + emergency.calls if name == 'Move')
    assert sink.latched
    frame('unlock', lease_id='fake-lease', stop_gen=session.core.stop_gen)
    measured()
    frame('cmd', lease_id='fake-lease', seq=session.last_seq+1, axes=[1.5,0,0])
    sink.drain()
    assert sink.pending == (0,0,0)   # 풀린 뒤에도 막대를 한 번 놓기 전에는 0


def test_two_sources_and_run_cannot_drive_server_mode():
    _, sink, _, _, session, client, measured, frame = rig()
    with pytest.raises(ValueError):
        sink.apply(command(velocity=(1.5,0,0)), source='phone')
    assert sink.latched
    frame('lease', lease_id='run', holder_type='RUN:fake')
    assert not session.connected and not session.lease_confirmed


def test_explicit_server_configuration_has_no_phone_listener(env, monkeypatch):
    for key in list(env):
        if key.startswith('FOOTHOLD_PHONE_'):
            del env[key]
    env.update(FOOTHOLD_AGENT_WS_URL='wss://server.invalid/api/v1/agent/ws', FOOTHOLD_AGENT_TOKEN='fake-token')
    original = builtins.__import__
    def guarded(name, *args, **kwargs):
        assert not name.startswith(('unitree', 'cyclonedds'))
        return original(name, *args, **kwargs)
    monkeypatch.setattr(builtins, '__import__', guarded)
    config = Config.from_env(env, server=True)
    assert config.server and config.phone is None and config.verifier is None and config.link
    with pytest.raises(ValueError):
        Config.from_env({**env, 'FH_GO2_DEDICATED_NIC':'0'}, server=True)
    with pytest.raises(ValueError):
        Config.from_env({**env, 'FOOTHOLD_AGENT_TOKEN':''}, server=True)


@pytest.mark.parametrize('fallback,sport_state', [(False,0),(True,0),(True,100)])
def test_real_loopback_ws_fake_sdk_disconnect_stops_and_locks(monkeypatch, fallback, sport_state, caplog):
    from types import SimpleNamespace as NS
    import time
    from websockets.asyncio.server import serve
    from foothold_agent.go2_direct.server import run
    original = builtins.__import__
    def guarded(name, *args, **kwargs):
        assert not name.startswith(('unitree_sdk2py', 'cyclonedds'))
        return original(name, *args, **kwargs)
    monkeypatch.setattr(builtins, '__import__', guarded)

    async def scenario():
        normal, emergency = FakeSport(), FakeSport()
        stop = asyncio.Event()
        captured = {}
        identity_checks = []
        def identity_check(approval, serial):
            assert serial == '0-0'
            identity_checks.append(serial)
            return True
        class Channel:
            closed = False
            handle = None
            counter = 0
            def subscribe(self, feedback):
                def sample():
                    self.counter += 1
                    feedback.lowstate(low(self.counter, sn=(0,0) if fallback else (1234,5678)))
                    feedback.sportmodestate(sport(self.counter, error_code=sport_state))
                    self.handle = asyncio.get_running_loop().call_later(.02, sample)
                sample()
            def close(self):
                self.closed = True
                self.handle.cancel()
        channel = Channel()
        def client_factory(session, sink, settings):
            client = Client(session, sink, settings)
            captured['client'] = client
            return client
        async def read(ws, predicate):
            async with asyncio.timeout(2):
                while True:
                    msg = json.loads(await ws.recv())
                    if predicate(msg):
                        return msg
        async def server(ws):
            assert (await read(ws, lambda x:x['t']=='hello'))['proto'] == 'fh-agent/2'
            await ws.send(json.dumps(dict(t='stop', stop_ref=42)))
            measured_state = await read(ws, lambda x:x['t']=='state' and x['stop_ref']==42)
            await ws.send(json.dumps(dict(t='lease', lease_id='fake-lease', holder_type='USER')))
            await ws.send(json.dumps(dict(t='unlock', lease_id='fake-lease', stop_gen=measured_state['stop_gen'])))
            await read(ws, lambda x:x['t']=='state' and x['latched'] is False)
            await ws.send(json.dumps(dict(t='cmd', lease_id='fake-lease', seq=0, axes=[0,0,0])))
            for seq in range(1, 45):
                await ws.send(json.dumps(dict(t='cmd', lease_id='fake-lease', seq=seq, axes=[1.5,0,.5])))
                await asyncio.sleep(.06)
                if ('Move',(1.5,0,.5)) in normal.calls:
                    break
            assert ('Move',(1.5,0,.5)) in normal.calls
            stop_counts = len(normal.calls), len(emergency.calls)
            await ws.close()
            # LINK-CHAIN L3 · L4: 같은 조종권자의 소켓 닫힘은 잠그지 않고 0 으로 선다 (출력 0 · 다음 움직임은 손 뗌 뒤)
            async with asyncio.timeout(.25):
                while captured['client'].sink.sink.pending != (0,0,0):
                    await asyncio.sleep(.001)
            assert not captured['client'].session.core.latch and not captured['client'].sink.sink.latched
            captured['latched_counts'] = len(normal.calls), len(emergency.calls)
            async with asyncio.timeout(.25):
                # Both independent lanes must stop before shutting workers down.
                # Ordinary latched ticks may append another Move(0) after STOP.
                # Check each lane's new zero/stop evidence within the SAME .25 s
                # deadline, then require only zero outputs after the close latch.
                # 소켓 닫힘은 링크 끊김: Move(0) 만, StopMove 없음 (걸음 모드 유지 · mai 12/01 03:30)
                while not all(('Move',(0,0,0)) in calls[start:]
                        for calls, start in zip((normal.calls, emergency.calls), stop_counts)):
                    await asyncio.sleep(.001)
            assert not any(('StopMove',()) in calls[start:]
                           for calls, start in zip((normal.calls, emergency.calls), stop_counts))
            stop.set()
        async with serve(server, '127.0.0.1', 0) as listener:
            port = listener.sockets[0].getsockname()[1]
            config = NS(approval=NS(robot_serial=None if fallback else '1234-5678',
                        serial_unavailable=fallback, robot_mac='02:00:00:00:00:01',
                        accept_error_codes=frozenset({100}) if sport_state else frozenset(), expires_at=time.time()+60),
                        link=Settings(f'ws://127.0.0.1:{port}/agent', 'fake-token'))
            await asyncio.wait_for(run(config, {}, stop=stop, channel_factory=lambda env:channel,
                connect_factory=lambda *a,**kw:(normal, emergency), client_factory=client_factory,
                identity_check=identity_check), 5)
        assert channel.closed
        if sport_state:
            assert '100(Agile)' in caplog.text
        if fallback:
            assert len(identity_checks) >= 2  # startup plus explicit resume, never a cached grant
        assert captured['client'].session.core.latch and captured['client'].sink.sink.latched
        assert captured['client'].sink.sink.pending == (0,0,0)
        for calls, start in zip((normal.calls, emergency.calls), captured['latched_counts']):
            assert all(method != 'Move' or velocity == (0,0,0) for method, velocity in calls[start:])
    asyncio.run(scenario())


def test_feedback_loss_reports_lock_and_requires_explicit_recovery():
    now, sink, normal, emergency, session, client, measured, frame = rig()
    frame('cmd', lease_id='fake-lease', seq=1, axes=[1.5,0,0])
    client._emit(session.feedback_lost())
    # 팀장 12/04 02:42: 피드백 끊김은 사람 STOP 이 아니다. 안에서 잠가 0 으로 서되 잠금으로 알리지 않는다
    assert session.connected and sink.latched and session.core.latch and not session._state()['latched']
    assert sink.check_watchdog()
    frame('cmd', lease_id='fake-lease', seq=2, axes=[1.5,0,0])
    assert sink.latched and sink.pending == (0,0,0)
    for seq in range(3, 12):   # 피드백이 돌아오면 「조종 시작」 없이 같은 풀기 관문으로 스스로 풀린다
        now.value += .05
        measured(); sink.drain()
        frame('cmd', lease_id='fake-lease', seq=seq, axes=[1.5,0,0])   # 쥔 막대
        sink.check_watchdog()   # 실행 루프처럼 감시도 돈다
    assert not session.core.latch and not sink.latched
    assert sink.pending == (0,0,0)   # 쥔 막대는 손 뗌 전에는 0
    frame('cmd', lease_id='fake-lease', seq=12, axes=[0,0,0])
    frame('cmd', lease_id='fake-lease', seq=13, axes=[1.5,0,0])
    sink.drain()
    sink.drain()
    assert hold_for(now, sink, session, measured, frame, [1.5,0,0]) == pytest.approx((1.5,0,0))


def test_server_si_table_is_exact_and_phone_forward_ceiling_matches():
    from foothold_agent.go2_direct.sink import PHONE_FORWARD_STEPS, SERVER_ALLOWED
    from apps.contracts.server_drive import ALLOWED as CONTRACT
    assert SERVER_ALLOWED == CONTRACT and len(SERVER_ALLOWED) == 17
    assert PHONE_FORWARD_STEPS == {step / 10 for step in range(3, 16)}


def test_server_diagonal_forward_and_side_together():
    # 팀장 12/05 19:46: 실기 서버 경유 대각선 = 앞뒤 1.5 + 옆 1 두 축 함께 (표 값만 · 비례 값은 그대로 거절)
    from foothold_agent.go2_direct.sink import server_velocity
    for vx in (1.5, -1.5):
        for vy in (1., -1.):
            assert server_velocity((vx, vy, 0.)) == (vx, vy, 0.)
    for bad in ((1.5, 1., .5), (1.2, .6, 0.), (1.5, .5, 0.)):
        with pytest.raises(ValueError):
            server_velocity(bad)


def test_local_narrower_turn_limit_also_bounds_server_output():
    from foothold_agent.go2_direct.sink import Limits
    _, sink, _, emergency, _, _, _, _ = rig()
    sink.limits = Limits(wz=(-.5, .5))
    sink.apply(command(velocity=(0., 0., .5)), source='server', input_received_at=sink.now())
    with pytest.raises(ValueError, match='local limit'):
        sink.apply(command(velocity=(0., 0., 2.5)), source='server', input_received_at=sink.now())
    assert sink.pending == (0., 0., 0.) and sink.latched
    assert sink.check_watchdog() and emergency.calls[-1] == ('StopMove', ())


@pytest.mark.parametrize('bad', [[.4,0,0],[1,0,0],[.6,0,0],[1.5000000001,0,0],[-1.5,0,.5],
    [1.5,1.5,0],[0,1.5,0],[0,-1.5,0],[0,0,1],[0,0,2.50001],[1.5,0,-2.50001],[True,0,0],[float('nan'),0,0]])
def test_outside_exact_server_table_stops_without_quantization(bad):
    _, sink, normal, emergency, session, client, measured, frame = rig()
    frame('cmd', lease_id='fake-lease', seq=1, axes=[1.5,0,0])
    frame('cmd', lease_id='fake-lease', seq=2, axes=bad)
    assert sink.latched and session.core.latch and sink.pending == (0,0,0)
    assert sink.check_watchdog() and emergency.calls[-1] == ('StopMove',())


def test_twenty_hz_new_neutral_is_real_input_and_does_not_trip_deadline():
    now, sink, normal, emergency, session, client, measured, frame = rig()
    for seq in range(1,31):
        now.value += .05
        measured()
        frame('cmd', lease_id='fake-lease', seq=seq, axes=[0,0,0])
        sink.drain()
        assert not sink.check_watchdog()
        assert not sink.latched
    assert normal.calls[-1] == ('Move',(0,0,0))


def test_readonly_server_mode_never_constructs_motion_adapter(monkeypatch):
    from foothold_agent.go2_direct.readonly import Config as ReadConfig, run as read_run
    import foothold_agent.go2_direct.server as motion
    def forbidden(*args,**kwargs):
        raise AssertionError('motion output construction forbidden')
    monkeypatch.setattr(motion, 'Go2Sink', forbidden)
    async def scenario():
        from types import SimpleNamespace as NS
        stop=asyncio.Event()
        observed={}
        class Subscribers:
            def __init__(self,state,nic): self.state=state
            def start(self):
                self.state.lowstate(low())
                self.state.sportmodestate(sport(velocity=(.01,0,0)))
            def close(self): observed['closed']=True
        class ObserverClient:
            def __init__(self,session,sink,settings): self.session=session
            async def run(self):
                self.session.connect()
                for frame in ({'t':'lease','lease_id':'bad','holder_type':'USER'},
                    {'t':'cmd','lease_id':'bad','seq':1,'axes':[1.5,0,0]},
                    {'t':'unlock','lease_id':'bad','stop_gen':2},{'t':'stop','stop_ref':42}):
                    self.session.receive(frame)
                value=self.session._state()
                # 원인 없는 STOP 은 이 읽기 전용 길에서 사람 STOP 으로 보이지 않는다 (팀장 12/04 02:42 잠금 보고는 사람 STOP 만)
                # 12/06 08:10 켜짐은 잠그지 않음: 읽기 전용 길은 어떤 프레임도 받지 않아 잠금 없이 0 그대로
                assert value['stop_ref']==0 and not self.session.core.latch and value['applied']==[0,0,0]
                assert value['battery']['soc']==75 and value['speed']==.01
                assert self.session.lease_id is None
                stop.set()
        config=ReadConfig('fake-robot','fake0',Settings('ws://127.0.0.1/ws','fake-token'))
        await read_run(config,stop=stop,subscriptions_factory=Subscribers,client_factory=ObserverClient)
        assert observed['closed']
    asyncio.run(scenario())


@pytest.mark.parametrize('target', [
    (1.5, 0., 0.), (-1.5, 0., 0.), (0., 1., 0.), (0., -1., 0.),
    (0., 0., 2.5), (0., 0., -2.5), (1.5, 0., 2.5), (1.5, 0., -2.5),
])
def test_server_reaches_max_in_two_seconds_and_brakes_in_point_three(target):
    now, sink, normal, _, session, _, measured, frame = rig()
    frame('cmd', lease_id='fake-lease', seq=1, axes=list(target))
    sink.drain()
    assert normal.calls[-1] == ('Move', (0., 0., 0.))
    for tick in range(1, 21):
        actual = hold_for(now, sink, session, measured, frame, target, .1, tick=.1)
        assert actual == pytest.approx(tuple(x * tick / 20 for x in target))
    assert actual == target
    frame('cmd', lease_id='fake-lease', seq=session.last_seq+1, axes=[0, 0, 0])
    for tick in range(1, 4):
        actual = hold_for(now, sink, session, measured, frame, [0, 0, 0], .1, tick=.1)
        assert actual == pytest.approx(tuple(x * (1 - tick/3) for x in target), abs=1e-10)
    assert actual == (0., 0., 0.) and not sink.latched


def test_combining_forward_with_a_held_turn_keeps_yaw_ramping():
    now, sink, _, _, session, _, measured, frame = rig()
    frame('cmd', lease_id='fake-lease', seq=1, axes=[0., 0., 2.5])
    hold_for(now, sink, session, measured, frame, [0., 0., 2.5], .5)
    # Forward is pressed between output ticks while the turn key stays held.
    now.value += .025
    frame('cmd', lease_id='fake-lease', seq=session.last_seq+1, axes=[1.5, 0., 2.5])
    now.value += .025
    sink.drain()
    assert sink.client.calls[-1][1] == pytest.approx((.01875, 0., .6875))


@pytest.mark.parametrize('sign', [1, -1])
def test_server_turn_reversal_brakes_then_accelerates_for_remaining_time(sign):
    now, sink, _, _, session, _, measured, frame = rig()
    target = [0., 0., sign * 2.5]
    frame('cmd', lease_id='fake-lease', seq=1, axes=target)
    hold_for(now, sink, session, measured, frame, target, 2.05)
    target[2] *= -1
    frame('cmd', lease_id='fake-lease', seq=session.last_seq+1, axes=target)
    for duration, turn in [(.15, 1.25), (.15, 0.), (.5, -.625), (1.5, -2.5)]:
        actual = hold_for(now, sink, session, measured, frame, target, duration)
        assert actual[2] == pytest.approx(sign * turn, abs=1e-10)
    # Brake from a legacy .5 target in .06 s, then accelerate for .04 s.
    target[2] = -sign * .5
    frame('cmd', lease_id='fake-lease', seq=session.last_seq+1, axes=target)
    assert hold_for(now, sink, session, measured, frame, target, .3)[2] == -sign * .5
    target[2] = sign * 2.5
    frame('cmd', lease_id='fake-lease', seq=session.last_seq+1, axes=target)
    assert hold_for(now, sink, session, measured, frame, target, .1)[2] == pytest.approx(sign * .05)


@pytest.mark.parametrize('forward', [(1.5, 0., 0.), (0., 1., 0.)])
def test_server_translation_reversal_brakes_to_zero_then_ramps_up(forward):
    now, sink, _, _, session, _, measured, frame = rig()
    frame('cmd', lease_id='fake-lease', seq=1, axes=list(forward))
    assert hold_for(now, sink, session, measured, frame, forward, 2., tick=.1) == forward
    reverse = tuple(-x for x in forward)
    frame('cmd', lease_id='fake-lease', seq=session.last_seq+1, axes=list(reverse))
    for tick in range(1, 4):
        actual = hold_for(now, sink, session, measured, frame, reverse, .1, tick=.1)
        assert actual == pytest.approx(tuple(x * (1 - tick/3) for x in forward), abs=1e-10)
    for tick in range(1, 21):
        actual = hold_for(now, sink, session, measured, frame, reverse, .1, tick=.1)
        assert actual == pytest.approx(tuple(x * tick / 20 for x in reverse))
    assert actual == reverse


@pytest.mark.parametrize('reason', ['stop', 'disconnect', 'lease', 'feedback', 'deadline'])
def test_safety_stop_bypasses_in_progress_ramp_without_elapsed_time(reason):
    now, sink, normal, emergency, session, client, measured, frame = rig()
    frame('cmd', lease_id='fake-lease', seq=1, axes=[1.5,0,2.5])
    actual = hold_for(now, sink, session, measured, frame, [1.5,0,2.5], .5)
    assert actual == pytest.approx((.375,0,.625))
    if reason == 'stop': frame('stop', stop_ref=42)
    elif reason == 'disconnect': client._emit(session.disconnect())
    elif reason == 'lease': frame('lease', lease_id=None, holder_type=None)
    elif reason == 'feedback': client._emit(session.feedback_lost())
    else: now.value += .301  # original operator input clock, no refresh
    stamp = now()
    assert sink.check_watchdog()
    assert now() == stamp
    # 소켓 끊김은 Move(0) 만 (걸음 모드 유지 · mai 12/01 03:30). 12/06 NOLATCH3 출력 멈춤 (deadline) 도 Move(0) 만
    # 12/06 17:44 Codex 3 차 막음 4: feedback_lost 도 자체 StopMove 없이 Move(0) 만 (사람 STOP · 조종권 하강은 지금 규칙)
    expected = [('Move',(0,0,0))] if reason in ('disconnect', 'deadline', 'feedback', 'lease') else [('Move',(0,0,0)), ('StopMove',())]
    assert emergency.calls[-len(expected):] == expected
    sink.drain()
    assert normal.calls[-len(expected):] == expected
    # 끊김은 안 잠금 (03:51 C). 12/06 08:10 출력 멈춤 (deadline) 도 잠그지 않음: 0 · 손 뗌 (팀장 12/01)
    assert sink._ramp_velocity == (0,0,0) and (sink.latched or reason in ('disconnect', 'deadline'))



def test_setup_approval_revocation_during_ramp_stops_on_close_lane():
    from types import SimpleNamespace as NS
    from foothold_agent.setup.runtime import Gate
    now, sink, _, emergency, session, _, measured, frame = rig()
    frame('cmd', lease_id='fake-lease', seq=1, axes=[1.5,0,0])
    assert hold_for(now, sink, session, measured, frame, [1.5,0,0], .5) == pytest.approx((.375,0,0))
    inputs = NS(feedback=session.feedback)
    gate = Gate(NS(name='fake0'), '1234-5678', inputs, ready=True,
                nic_matches=lambda: True, now=now)
    gate.session, gate.active = session, ServerSink(sink, session)
    stamp = now()
    gate.revoke()
    assert now() == stamp and sink.latched and sink._closed.is_set()
    # 승인 거둠은 사람 STOP 이 아니다: 잠금 (정지 세대) 없이 Move(0) 만 (Codex 12/06 4 차 막음 2)
    assert gate.active is None and not session.core.latch and session.lease_id is None
    assert emergency.calls[-1:] == [('Move',(0,0,0))] and ('StopMove',()) not in emergency.calls
    assert sink._ramp_velocity == (0,0,0)

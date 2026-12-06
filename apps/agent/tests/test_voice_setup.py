"""팀장 11/30 11:47 「음성 명령 다 해」: 실기 Jetson 이 도는 설치 길 (setup --headless --onboard → setup.runtime.run) 에도
go2_direct runtime 과 같은 설정 (FOOTHOLD_VOICE_NAME) 으로 음성을 붙인다.

설치 길에서 조종권 · 현장 승인의 주인은 서버다. 음성 정지는 로봇 안에서 바로 (앱 사람 STOP 과 같은 잠김) ·
움직임 말은 조종권을 만들거나 빌리지 않고 까닭만 대답한다 (서버 lease · 현장 승인 규칙 그대로).
"""
import asyncio
from pathlib import Path
import sys
import threading
import time
from types import SimpleNamespace as NS

import pytest

from foothold_agent.link.client import Client
from foothold_agent.link.session import MotionCommand
from foothold_agent.safety.core import Z
from foothold_agent.setup.runtime import Inputs, run
from foothold_agent.setup.view import Status
from foothold_agent.voice import runner as voice_runner, sound
from foothold_agent.voice.actor import SessionActor
from foothold_agent.voice.runner import REPLY, Runner
from foothold_agent.voice.wake import Flow
from test_setup_pairing import (credentials, rig, low, sport, NIC_VALUE, OfflineSink, FakeSport,  # noqa: F401
                                no_real_sdk)
from test_voice_wake import FORWARD, Clock, LoopThread, NAMES, fake_relay, h, quiet, scripted_local, tone  # noqa: F401 (h 는 fixture)

DRIVES = {'forward': [0.5, 0, 0], 'back': [-0.3, 0, 0], 'left': [0, 0.3, 0], 'right': [0, -0.3, 0],
          'turn_left': [0, 0, 0.8], 'turn_right': [0, 0, -0.8], 'turn_around': [0, 0, 0.8]}
# 서버 voice.WORDS 의 정지 밖 낱말 전부 (go2_direct Actor 와 같은 VoiceResult 꼴)
MOVES = [{'transcript': k, 'command': k, 'drive': {'axes': v, 'duration_s': 2.0}} for k, v in DRIVES.items()] + [
    {'transcript': '앉아', 'command': 'sit', 'drive': None, 'posture': 'stand_down'},
    {'transcript': '엎드려', 'command': 'lie_down', 'drive': None, 'posture': 'stand_down'},
    {'transcript': '일어나', 'command': 'stand', 'drive': None, 'posture': 'stand_up'},
    {'transcript': '재개', 'command': 'resume', 'drive': None, 'run_op': 'resume'},
    {'transcript': '복귀', 'command': 'return', 'drive': None, 'run_op': 'return'}]
STOP = {'transcript': '멈춰', 'command': 'stop', 'drive': None}
STATUS = {'transcript': '상태 알려줘', 'command': 'status', 'drive': None}


def events(session):
    return [m['data'] for _, m in session._messages.memory if m.get('code') == 'VOICE_COMMAND']


def execute(actor, result, **kw):
    return asyncio.run(actor.execute(result, **kw))


def open_and_drive(gate, session, client, activate, inputs):
    """승인 → 출력 켬 → 서버 STOP · lease USER · 풀기 · 전진 1.5 (앱 입력과 같은 서버 프레임 · 측정 새로)."""
    def frame(t, **kw):
        client._emit(session.receive({'t': t, **kw}))
    n = [10]

    def measured():
        n[0] += 1
        inputs.lowstate(low(n[0]))
        inputs.sportmodestate(sport(n[0]))
        inputs.feedback.consume(client)
    frame('field_approval', expires_at=1100)
    activate()
    sink = gate.active.sink
    measured()
    frame('stop', stop_ref=41)
    sink.check_watchdog()
    frame('lease', lease_id='L1', holder_type='USER')
    measured()
    frame('unlock', lease_id='L1', stop_gen=session.core.stop_gen)
    measured()
    frame('cmd', lease_id='L1', seq=0, axes=[0, 0, 0])
    frame('cmd', lease_id='L1', seq=1, axes=[1.5, 0, 0])
    assert not session.core.latch and sink.pending == (1.5, 0, 0)  # 앱 입력으로 움직이는 중
    return sink


def test_vocabulary_matches_server_words():
    root = Path(__file__).resolve().parents[3]
    sys.path.insert(0, str(root))
    try:
        from apps.server.fh_server import voice as server_voice
    except Exception:
        pytest.skip('server module not importable in this venv')
    finally:
        sys.path.remove(str(root))
    assert set(server_voice.WORDS) == {m['command'] for m in MOVES} | {'stop', 'status'}
    for m in MOVES:
        r = server_voice.result(m['transcript'], m['command'])
        assert (r.drive.axes if r.drive else None) == ([float(v) for v in m['drive']['axes']] if m['drive'] else None)


# ---------------------------------------------------------------- 정지: 언제나 · 같은 STOP 길 · 풀지 않음

def test_voice_stop_latches_moving_robot_like_operator_stop():
    gate, session, client, inputs, wall, now, nic_ok, made, activate = rig()
    open_and_drive(gate, session, client, activate, inputs)
    last_server, lease, seq = session.last_server, session.lease_id, session.last_seq
    actor = SessionActor(session, client, gate)
    assert execute(actor, STOP) == 'stopped'
    assert session.core.latch and session.core.latch_cause == 'user_stop' and session.operator_stop
    sink = gate.active.sink
    sink.check_watchdog()
    assert session.core.out == Z and sink.latched and sink.pending == Z
    assert ('StopMove', ()) in made[0][0].calls + made[0][1].calls
    # 서버 프레임이 아님: 연결 생존 시계 · lease · seq 는 그대로 (조종권은 서버 것)
    assert session.last_server == last_server and session.lease_id == lease and session.last_seq == seq
    assert events(session)[-1]['outcome'] == 'stopped' and events(session)[-1]['command'] == 'stop'
    # 음성으로 풀 수 없다: 재개 · 전진은 잠김 까닭만, 잠김 그대로
    for m in MOVES:
        assert execute(actor, m) == 'latched'
    assert session.core.latch and session.core.out == Z
    # 풀기는 서버 unlock (앱) 으로만: 기존 길 그대로 동작
    client._emit(session.receive({'t': 'unlock', 'lease_id': 'L1', 'stop_gen': session.core.stop_gen}))
    gate.revoke()


def test_voice_stop_with_gate_closed_keeps_priority_for_next_approval():
    gate, session, client, inputs, wall, now, nic_ok, made, activate = rig()
    actor = SessionActor(session, client, gate)
    assert execute(actor, STOP) == 'stopped'
    assert made == [] and session.core.latch and session.operator_stop
    client._emit(session.receive({'t': 'field_approval', 'expires_at': 1100}))
    activate()
    assert gate.active.sink.latched  # 승인이 켜져도 잠김으로 시작 (서버 STOP 과 같은 우선)
    gate.revoke()


# ---------------------------------------------------------------- 움직임 말: 서버 관문 그대로 · 몸을 움직이지 않음

def test_voice_moves_refused_when_field_gate_closed_and_replied():
    gate, session, client, inputs, wall, now, nic_ok, made, activate = rig()
    actor = SessionActor(session, client, gate)
    for m in MOVES:
        assert execute(actor, m) == 'gate_closed'
    assert made == [] and session.core.out == Z and session.lease_id is None
    assert [e['command'] for e in events(session)] == [m['command'] for m in MOVES]
    assert all(e['outcome'] == 'gate_closed' and '현장 승인 없음' in e['reason'] for e in events(session))
    assert REPLY['gate_closed'] == 'refused'


class Forward:
    """서버 POST /api/v1/agent/voice/command 자리 (Relay.command). 답을 차례로 돌려준다."""

    def __init__(self, *answers):
        self.answers, self.calls = list(answers), []

    def __call__(self, command, transcript):
        self.calls.append((command, transcript))
        answer = self.answers.pop(0) if self.answers else {'delivered': True, 'reason': None}
        if isinstance(answer, Exception):
            raise answer
        return answer


def test_voice_moves_go_to_the_server_not_the_body_and_never_touch_the_lease():
    """몸 명령은 로봇 안에서 움직이지 않고 서버로만 (서버가 조종권 쥔 화면에 보냄). 로봇 쪽 lease · seq · 출력 그대로."""
    from foothold_agent.voice.relay import RelayError
    gate, session, client, inputs, wall, now, nic_ok, made, activate = rig()
    open_and_drive(gate, session, client, activate, inputs)
    calls = [len(c.calls) for c in made[0]]
    before = (session.lease_id, session.holder_type, session.last_seq, session.core.intent, session.core.latch)
    forward = Forward()
    actor = SessionActor(session, client, gate, forward=forward)
    for m in MOVES:
        assert execute(actor, m) == 'sent'
    assert forward.calls == [(m['command'], m['transcript']) for m in MOVES]
    assert (session.lease_id, session.holder_type, session.last_seq, session.core.intent, session.core.latch) == before
    new = [c for n, sport_ in zip(calls, made[0]) for c in sport_.calls[n:]]
    assert not any(c[0] == 'Move' and c[1] != (0, 0, 0) for c in new) and len(made) == 1
    assert all(e['outcome'] == 'sent' and '조종 중인 화면' in e['reason'] for e in events(session)[-len(MOVES):])
    # 조종권 쥔 화면 없음 · 서버에 닿지 않음: 몸은 그대로, 까닭만
    forward.answers = [{'delivered': False, 'reason': 'no_lease'}, RelayError('SERVER_UNREACHABLE')]
    assert execute(actor, MOVES[0]) == 'no_lease' and execute(actor, MOVES[0]) == 'server_error'
    assert REPLY['no_lease'] == 'no_lease' and REPLY['sent'] == 'sent'
    assert session.core.intent == before[3]
    client._emit(session.receive({'t': 'lease', 'lease_id': 'R1', 'holder_type': 'RUN:r1'}))
    assert execute(actor, MOVES[0]) == 'gate_closed'  # 설치 길은 RUN lease 를 받지 않음 (연결을 끊고 승인 닫힘)
    gate.revoke()


def test_latched_gate_closed_stop_and_status_never_reach_the_server():
    gate, session, client, inputs, wall, now, nic_ok, made, activate = rig()
    forward = Forward()
    actor = SessionActor(session, client, gate, forward=forward)
    assert execute(actor, MOVES[0]) == 'gate_closed'  # 승인 닫힘
    open_and_drive(gate, session, client, activate, inputs)
    assert execute(actor, STOP) == 'stopped' and session.core.latch  # 정지는 로봇 안에서 바로
    for m in MOVES:
        assert execute(actor, m) == 'latched'  # 잠김 중 거절 (풀기는 앱에서)
    assert execute(actor, STATUS) == 'status_latched'
    assert forward.calls == []
    gate.revoke()


def test_system_latch_goes_to_the_server_and_server_reasons_come_back():
    """서버 판 (팀장 12/04 01:59 · REPORT 6 절): 사람 STOP 이 아닌 잠금은 서버가 판단 (서버가 풀고 몸). 서버 거절 까닭은 그대로."""
    gate, session, client, inputs, wall, now, nic_ok, made, activate = rig()
    forward = Forward()
    actor = SessionActor(session, client, gate, forward=forward)
    open_and_drive(gate, session, client, activate, inputs)
    session.core._lock('robot_stop')                       # 시스템 잠금 (사람 STOP 아님)
    assert session.core.latch and session.core.latch_cause != 'user_stop'
    assert execute(actor, MOVES[0]) == 'sent' and len(forward.calls) == 1
    forward.answers = [{'delivered': False, 'reason': r} for r in ('remote_active', 'latched', 'refused', None)]
    assert [execute(actor, MOVES[0]) for _ in range(4)] == ['remote_active', 'latched', 'refused', 'no_lease']
    assert '리모컨으로 조종 중' in events(session)[-4]['reason']
    gate.revoke()


def test_setup_path_routes_voice_replies_to_the_app_like_go2_direct():
    """REPORT 6 절: 설치 길 (실기 Jetson) 도 integ go2_direct 와 같은 약속. hello voice_reply_routing · voice.routing app 이면
    대답은 voice.reply 로 (본체 스피커 아님) · body 로 돌리면 앱으로 안 감 · 끊기면 비움."""
    gate, session, client, inputs, wall, now, nic_ok, made, activate = rig()
    session.voice_reply_routing = True
    session.disconnect()
    hello = session.connect().messages[0]
    assert hello['voice_reply_routing'] is True
    replies = lambda: [m for m in session.tick().messages if m.get('t') == 'voice.reply']
    session.queue_voice_reply('done')
    assert replies() == []                                   # 기본 body: 앱으로 안 감
    session.receive({'t': 'voice.routing', 'output': 'app'})
    session.queue_voice_reply('done')
    assert replies() == [{'t': 'voice.reply', 'cue': 'done'}] and replies() == []
    session.queue_voice_reply('wake')
    session.disconnect()
    session.connect()
    assert replies() == []                                   # 끊긴 사이 것은 버림
    session.receive({'t': 'voice.routing', 'output': 'body'})
    session.queue_voice_reply('done')
    assert replies() == []
    gate.revoke()


def test_relay_command_posts_json_with_agent_token():
    import json
    from io import BytesIO
    from urllib.error import HTTPError
    from foothold_agent.voice.relay import Relay, RelayError
    seen = []

    class Reply(BytesIO):
        def __enter__(self):
            return self

        def __exit__(self, *a):
            return False

    class Opener:
        def __init__(self, reply):
            self.reply = reply

        def open(self, request, timeout):
            seen.append((request.full_url, request.get_method(), dict(request.header_items()), request.data, timeout))
            if isinstance(self.reply, Exception):
                raise self.reply
            return Reply(self.reply)
    relay = Relay('https://server.test', 'fake-agent-token', opener=Opener(b'{"delivered": true, "reason": null}'))
    assert relay.command('forward', '앞으로 가') == {'delivered': True, 'reason': None}
    url, method, headers, data, timeout = seen[-1]
    assert url == 'https://server.test/api/v1/agent/voice/command' and method == 'POST' and timeout <= 5
    assert headers['Authorization'] == 'Bearer fake-agent-token' and headers['Content-type'] == 'application/json'
    assert json.loads(data) == {'command': 'forward', 'transcript': '앞으로 가'}
    bad = Relay('https://server.test', 'fake-agent-token', opener=Opener(b'[]'))
    with pytest.raises(RelayError):
        bad.command('forward', 'x')
    denied = Relay('https://server.test', 'fake-agent-token', opener=Opener(
        HTTPError('https://server.test', 403, 'x', {}, BytesIO(b'{"error": {"code": "FORBIDDEN"}}'))))
    with pytest.raises(RelayError) as error:
        denied.command('forward', 'x')
    assert error.value.code == 'FORBIDDEN'


def test_mark_changes_on_stop_lease_and_approval_so_old_speech_is_stale():
    gate, session, client, inputs, wall, now, nic_ok, made, activate = rig()
    actor = SessionActor(session, client, gate)
    mark = actor.mark()
    client._emit(session.receive({'t': 'field_approval', 'expires_at': 1100}))
    activate()
    gate.revoke()
    assert actor.mark() != mark and execute(actor, MOVES[0], mark=mark) == 'stale'
    assert execute(actor, STOP, mark=mark) == 'stopped'  # 정지는 세대가 바뀌어도 버리지 않음


# ---------------------------------------------------------------- 마이크 → Runner → SessionActor (가짜 받아쓰기 · 서버)

def drive(session, client, gate, texts, results):
    pcm = quiet(1) + tone(0.7) + quiet(0.8) + tone(0.6) + quiet(1)
    io, clock = sound.Recorded([]), Clock()

    def chunks():
        for i in range(0, len(pcm), 3200):
            clock.t += 0.1
            yield pcm[i:i + 3200]
    io.chunks = chunks
    relay = fake_relay(results)
    with LoopThread() as loop:
        r = Runner(io, Flow(scripted_local(texts), NAMES, now=clock), relay,
                   SessionActor(session, client, gate), loop, now=clock)
        r.run()
    return r, relay


def test_runner_spoken_stop_latches_setup_session_without_server():
    gate, session, client, inputs, wall, now, nic_ok, made, activate = rig()
    open_and_drive(gate, session, client, activate, inputs)
    r, relay = drive(session, client, gate, ['멈춰'], [])
    assert relay.sent == [] and [o for k, o in r.log if k == 'command'] == ['stopped']
    assert session.core.latch and session.core.latch_cause == 'user_stop' and session.core.out == Z
    gate.revoke()


def test_runner_wake_then_forward_is_refused_and_answered():
    gate, session, client, inputs, wall, now, nic_ok, made, activate = rig()
    r, relay = drive(session, client, gate, ['헤이 풋홀드'], [FORWARD])
    assert [k for k, _ in r.log] == ['wake', 'command'] and r.log[-1][1] == 'gate_closed'
    assert len(relay.sent) == 1 and made == [] and session.core.out == Z
    assert events(session)[-1]['outcome'] == 'gate_closed'


# ---------------------------------------------------------------- setup.runtime.run 이 붙이는지 · 꺼지면 아무것도

def run_setup(monkeypatch, attach, *, connected=True, check=None, **extra):
    monkeypatch.setattr(voice_runner, 'attach', attach)
    inputs = Inputs()

    async def scenario():
        stop, seen, sequence = asyncio.Event(), {}, [0]

        def pulse():
            sequence[0] += 1
            inputs.lowstate(low(sequence[0]))
            inputs.sportmodestate(sport(sequence[0]))
            seen['pulse'] = asyncio.get_running_loop().call_later(.01, pulse)

        class FakeClient(Client):
            async def run(self):
                seen['client'] = self
                if not connected:
                    await stop.wait()
                    return
                self._emit(self.session.connect())
                while not stop.is_set():
                    self._emit(self.session.receive(dict(t='ping', seq=sequence[0])))
                    await asyncio.sleep(.02)

        class Publisher:
            source = NS(close=lambda: None)

            async def run(self):
                await stop.wait()
        recorder = NS(notice='', stopped=threading.Event(), start=lambda: None, close=lambda: None)
        pulse()
        task = asyncio.create_task(run(credentials(), NIC_VALUE, inputs, object(), ready=True,
            check_nic=lambda: True, status=Status(), stop=stop, client_factory=FakeClient,
            connect=lambda *a: (FakeSport(), FakeSport()), sink_factory=OfflineSink,
            media_factory=lambda *a, **k: Publisher(), recorder_factory=lambda *a, **k: recorder, **extra))
        try:
            deadline = time.monotonic() + 3
            while 'client' not in seen or (connected and not seen['client'].session.connected):
                assert time.monotonic() < deadline and not task.done()
                await asyncio.sleep(.01)
            await asyncio.sleep(.1)
            assert not task.done()
            if check is not None:
                check()
        finally:
            stop.set()
            seen['pulse'].cancel()
            await asyncio.wait_for(task, 3)
        return seen['client']
    return asyncio.run(scenario())


def test_setup_runtime_attaches_voice_with_session_actor(monkeypatch):
    monkeypatch.setenv('FOOTHOLD_VOICE_NAME', '풋홀드')
    calls, closed = [], []

    replies = []

    def attach(hub, env, *, token, ws_url, actor=None, loop=None, app_reply=None):
        calls.append((hub, env.get('FOOTHOLD_VOICE_NAME'), token, ws_url, actor))
        replies.append(app_reply)
        return NS(close=lambda: closed.append(True))
    client = run_setup(monkeypatch, attach)
    assert len(calls) == 1
    assert replies[0] is not None and replies[0]('done') is False  # 대답을 앱으로 (기본 body 면 본체로)
    assert client.session.voice_reply_routing is True
    hub, name, token, url, actor = calls[0]
    assert hub is None and name == '풋홀드'
    assert token == credentials().link.token and url == credentials().link.url
    assert isinstance(actor, SessionActor) and actor.session is client.session and actor.gate is client.sink
    assert actor.client is client and actor.ready() in (True, False)
    assert actor.forward.__wrapped__.__self__.origin == 'http://127.0.0.1'  # 같은 서버 (링크 주소에서) · 같은 토큰
    assert actor.forward.__wrapped__.__self__.token == credentials().link.token
    assert closed == [True]


def test_stock_boot_plays_ready_without_start_server_or_mic_pcm(monkeypatch):
    monkeypatch.setenv('FOOTHOLD_VOICE_NAME', '풋홀드')
    replies = sound.Replies(Path(__file__).resolve().parents[1] / 'voice-replies')
    io = sound.Recorded([])
    runners, played = [], []
    io.play = played.append

    def attach(*args, actor, **kwargs):
        runner = Runner(io, Flow(scripted_local([]), NAMES, now=time.monotonic), fake_relay([]),
                        actor, None, replies=replies)
        runners.append(runner)
        runner.feed(sound.CUE_TICK)
        assert played == []
        return runner

    def check():
        runner, = runners
        session = runner.actor.session
        assert not session.connected and session.gate.active is None and session.core.st is None
        runner.feed(sound.CUE_TICK)
        runner.feed(sound.CUE_TICK)
        ready_pcm = replies.pcm('ready', chime=False)
        assert ready_pcm and played == [ready_pcm]
        assert runner.cue_log == ['ready']

    run_setup(monkeypatch, attach, connected=False, check=check)


@pytest.mark.parametrize('registered', [True, False])
def test_setup_runtime_tells_voice_it_was_just_registered(monkeypatch, registered):
    # 12/01: setup connect 가 이 실행에서 페어링을 마쳤을 때만 「로봇이 풋홀드에 등록되었습니다」
    monkeypatch.setenv('FOOTHOLD_VOICE_NAME', '풋홀드')
    told = []
    run_setup(monkeypatch, lambda *a, **k: NS(close=lambda: None, registered=lambda: told.append(True)),
              registered=registered)
    assert told == ([True] if registered else [])


def test_setup_runtime_without_voice_name_loads_nothing(monkeypatch):
    monkeypatch.delenv('FOOTHOLD_VOICE_NAME', raising=False)
    monkeypatch.delenv('FOOTHOLD_SETUP_VOICE', raising=False)
    calls = []
    run_setup(monkeypatch, lambda *a, **k: calls.append(a))
    assert calls == []


def test_setup_runtime_bundle_without_voice_name_still_attaches_cues(monkeypatch):
    # 12/05: 묶음 launch 는 FOOTHOLD_SETUP_VOICE=1 · 이름 덧붙임 설정이 없는 EDU 도 켜짐 인사 · 리모컨 · 정지 말은 낸다
    monkeypatch.delenv('FOOTHOLD_VOICE_NAME', raising=False)
    monkeypatch.setenv('FOOTHOLD_SETUP_VOICE', '1')
    calls = []
    run_setup(monkeypatch, lambda *a, **k: calls.append(k.get('actor')) or NS(close=lambda: None, registered=lambda: None))
    assert len(calls) == 1 and isinstance(calls[0], SessionActor)


def test_setup_runtime_keeps_running_when_voice_fails(monkeypatch, caplog):
    monkeypatch.setenv('FOOTHOLD_VOICE_NAME', '풋홀드')

    def attach(*a, **k):
        raise FileNotFoundError('/secret/path 10.0.0.1')
    run_setup(monkeypatch, attach)  # 끝까지 돈다
    text = caplog.text
    assert 'VOICE start_failed type=FileNotFoundError' in text and '10.0.0.1' not in text and '/secret' not in text


# ---------------------------------------------------------------- 11/30 mai 11:58: 엎드려 (lie_down) · 상태 알려줘 (status)

def test_status_is_spoken_never_moves_and_works_in_every_state():
    gate, session, client, inputs, wall, now, nic_ok, made, activate = rig()
    actor = SessionActor(session, client, gate)
    assert execute(actor, STATUS) == 'status_gate_closed'  # 승인 닫힘이어도 알려 줌 (읽기만)
    assert made == [] and session.lease_id is None
    sink = open_and_drive(gate, session, client, activate, inputs)
    before = (session.lease_id, session.last_seq, session.core.intent, session.core.latch, sink.pending)
    assert execute(actor, STATUS) == 'status_ready'
    assert (session.lease_id, session.last_seq, session.core.intent, session.core.latch, sink.pending) == before
    assert execute(actor, STOP) == 'stopped'
    assert execute(actor, STATUS) == 'status_latched'
    said = events(session)[-1]
    assert said['command'] == 'status' and said['outcome'] == 'status_latched'
    assert '정지 잠김' in said['reason'] and '배터리 75%' in said['reason']
    assert REPLY['status_latched'] == 'status'
    old = actor.mark()
    gate.revoke()
    assert execute(actor, STATUS, mark=old) == 'status_gate_closed'  # 몸 명령이 아니라 세대가 바뀌어도 버리지 않음


def test_hub_actor_lie_down_uses_posture_path_and_status_never_moves(h):
    from test_voice_cues import lying_actor, posture_hub
    from test_voice_wake import moved, voice_events
    assert asyncio.run(actor_for(h).execute(STATUS)) == 'status_ready'
    sent = posture_hub(h)
    before = len(h.outputs)
    a = lying_actor(h, sent)
    assert asyncio.run(a.execute({'transcript': '엎드려', 'command': 'lie_down', 'posture': 'stand_down'})) == 'done'
    assert sent == ['stand_down'] and not moved(h, before)
    assert voice_events(h)[-2]['outcome'] == 'status_ready'
    event = voice_events(h)[-1]
    assert event['command'] == 'lie_down' and '음성으로 엎드리기함' in event['reason']  # integ voice_reason
    # 팀장 12/06 04:29: 엎드린 뒤의 안쪽 잠금은 사람 STOP 이 아니므로 음성 상태에 「정지 잠김」 으로 알리지 않는다
    assert asyncio.run(a.execute(STATUS)) == 'status_ready' and sent == ['stand_down']


def actor_for(h):
    from test_voice_wake import actor
    return actor(h)


# ---------------------------------------------------------------- 12/05 팀장 14:54: 켜짐 인사 · 리모컨 안내 (가짜 SDK · 가짜 스피커 · 실제 attach)

@pytest.mark.parametrize('name', ['', '풋홀드'])
def test_bundle_boot_says_ready_once_and_remote_once_without_wake_model(monkeypatch, name):
    """조선대 12/04: 묶음 업데이트 venv 에 faster-whisper 가 없고 (Go2 X) · 이름 설정이 없어 (EDU) 음성 Runner 가 안 떠
    「풋홀드 준비됐습니다」 가 사라졌다. 이제 알림 말만 내는 Runner 가 떠서 켜짐 인사 1 번, 리모컨을 여러 번 잡았다 놓아도 안내 1 번."""
    from foothold_agent.go2_direct import server as drive_server
    import test_voice_setup as me
    from test_go2_remote_priority import packet
    if name:
        monkeypatch.setenv('FOOTHOLD_VOICE_NAME', name)
    else:
        monkeypatch.delenv('FOOTHOLD_VOICE_NAME', raising=False)
    monkeypatch.setenv('FOOTHOLD_SETUP_VOICE', '1')
    monkeypatch.setenv('FOOTHOLD_VOICE_IO', 'spool')
    monkeypatch.setenv('FOOTHOLD_VOICE_REPLIES', str(Path(__file__).resolve().parents[1] / 'voice-replies'))
    monkeypatch.setattr(voice_runner, 'Local', lambda *a, **k: (_ for _ in ()).throw(ImportError('faster_whisper')))
    monkeypatch.setattr(voice_runner, 'READY_BOOT_DELAY_S', 0.0)
    monkeypatch.setattr(drive_server, 'REMOTE_SHOW_S', 0.15)
    replies = sound.Replies(Path(__file__).resolve().parents[1] / 'voice-replies')
    names = {len(replies.pcm(n, chime=False)): n for n in ('ready', 'why-remote')}
    played, closed = [], threading.Event()

    class Speaker:  # 가짜 본체 스피커 (마이크 조각 없음 · CUE_TICK 만)
        def chunks(self):
            while not closed.is_set():
                time.sleep(.05)
                yield sound.CUE_TICK

        def play(self, pcm):
            played.append(names.get(len(pcm), 'other'))

        def close(self):
            closed.set()
    monkeypatch.setattr(voice_runner, 'make_io', lambda env, report: Speaker())
    stick = [False]
    base_low = me.low

    def low_with_remote(seq):
        msg = base_low(seq)
        msg.wireless_remote = packet(ly=.8) if stick[0] else packet()
        return msg
    monkeypatch.setattr(me, 'low', low_with_remote)
    real_attach, runners = voice_runner.attach, []

    def attach(*a, **k):
        runner = real_attach(*a, **k)
        runners.append(runner)
        return runner

    def wait(cond, s=3.0):
        end = time.monotonic() + s
        while not cond():
            assert time.monotonic() < end, played
            time.sleep(.02)

    def check():
        runner, = runners
        assert runner.flow.local is voice_runner._deaf
        wait(lambda: played == ['ready'])                     # 켜짐 인사 1 번 (순정 Sport 표본 · START 실행기 없음)
        session, seq = runner.actor.session, [10_000]

        def hold(on, s):  # check 는 이벤트 루프 안에서 돈다: 표본을 몸 되먹임에 바로 넣는다 (가짜 DDS 수신)
            stick[0] = on
            end = time.monotonic() + s
            while time.monotonic() < end:
                seq[0] += 1
                session.feedback.lowstate(low_with_remote(seq[0]))
                session.feedback.sportmodestate(sport(seq[0]))
                time.sleep(.02)
        for _ in range(4):                                     # 리모컨 잡기 · 놓기 4 번
            hold(True, .4)
            assert session.remote_control
            hold(False, .4)
            assert not session.remote_control
            runner.cue_at.clear()                              # 막음 시간 (CUE_GAP_S) 이 지난 것으로
        assert played == ['ready', 'why-remote']               # 안내는 처음 잡았을 때 1 번
    run_setup(monkeypatch, attach, check=check)
    wait(closed.is_set)  # 끝낼 때 음성 실도 닫힘

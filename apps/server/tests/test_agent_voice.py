"""로봇 마이크 음성 (A24 · 11/29): POST /api/v1/agent/voice. 에이전트 토큰 관문 · A6 과 같은 낱말 · 서버는 로봇에 보내지 않음."""
import os
from pathlib import Path

import pytest
from apps.contracts import models as C
from apps.server.fh_server import voice as V
from .test_realtime import agent, app_token, rt  # noqa: F401
from .test_voice import Fake as _Fake


class Fake(_Fake):
    async def __call__(self, audio, prompt=None):
        self.prompt = prompt
        return await super().__call__(audio)


def post(client, headers, body=b'RIFF0000WAVE', kind='audio/wav'):
    return client.post('/api/v1/agent/voice', headers={**headers, 'content-type': kind}, content=body)


def bearer(seeded, which='mine'):
    return {'authorization': 'Bearer fake-test-' + str(seeded['robots'][which])}


def test_agent_token_gets_the_same_words_and_nothing_is_sent(client, seeded, rt):
    rid = str(seeded['robots']['mine'])
    with agent(client, seeded):
        before = rt.arbiter.robot(rid).stop_ref
        for text, command in (('앞으로 가', 'forward'), ('멈춰', 'stop'), ('안녕하세요', None), ('복귀', 'return')):
            rt.voice = Fake(text)
            response = post(client, bearer(seeded))
            assert response.status_code == 200, response.text
            body = C.VoiceResult.model_validate(response.json())
            assert (body.transcript, body.command, body.stop_delivered) == (text, command, None)
            assert (body.drive is not None) == (command in V.DRIVES)
        # 정지 낱말이어도 서버는 STOP 을 걸지 않는다 (로봇 안 Hub 가 이미 건다).
        assert rt.arbiter.robot(rid).stop_ref == before


def test_gates(client, seeded, rt):
    rt.voice = fake = Fake('정지')
    assert post(client, {}).status_code == 401
    assert post(client, {'authorization': 'Bearer wrong'}).status_code == 403
    assert post(client, app_token(client)).status_code == 403  # 사람 토큰은 이 길을 못 쓴다
    assert post(client, bearer(seeded), kind='text/plain').json()['error']['code'] == 'VOICE_AUDIO_INVALID'
    assert post(client, bearer(seeded), body=b'').json()['error']['code'] == 'VOICE_AUDIO_INVALID'
    assert post(client, bearer(seeded), body=b'x' * (V.MAX_BYTES + 1)).status_code == 413
    assert fake.calls == []
    for error, code in ((V.Unavailable(), 'VOICE_UNAVAILABLE'), (BlockingIOError(), 'VOICE_BUSY'),
                        (ValueError(), 'VOICE_AUDIO_INVALID')):
        rt.voice = Fake(error)
        assert post(client, bearer(seeded)).json()['error']['code'] == code


# ---------------------------------------------------------------- 앱 마이크 깨우기 (팀장 18:15)

def wake(client, rid, headers, body=b'RIFF0000WAVE'):
    return client.post(f'/api/v1/robots/{rid}/voice/wake', headers={**headers, 'content-type': 'audio/wav'}, content=body)


def test_wake_word_gate_on_the_app_path(client, seeded, rt, monkeypatch):
    from .test_realtime import receive, reply, screen, send
    monkeypatch.setenv('FH_VOICE_WAKE_NAMES', '풋홀드')
    headers = app_token(client)
    rid = seeded['robots']['mine']
    with agent(client, seeded) as ag, screen(client, headers) as ws:
        before = rt.arbiter.robot(str(rid)).stop_ref
        for text in ('앞으로 가', '안녕하세요', '헤이 구글 앞으로', '헤이 복귀해', '그만큼 좋아요'):
            rt.voice = Fake(text)
            assert wake(client, rid, headers).json() == {'woke': False, 'result': None}  # 깨우기 말 없음: 글도 안 돌려주고 정지도 없음
        assert rt.arbiter.robot(str(rid)).stop_ref == before
        # 정지 말은 이름 없이도 (정지 우선 · mai 11/29 20:19)
        rt.voice = Fake('멈춰')
        body = C.VoiceWake.model_validate(wake(client, rid, headers).json())
        assert body.woke and body.result.command == 'stop' and body.result.stop_delivered is True
        receive(ag, 'stop')
        rt.voice = Fake('헤이 풋홀드')
        assert wake(client, rid, headers).json() == {'woke': True, 'result': None}
        rt.voice = Fake('헤이 풋홀드 앞으로')
        body = C.VoiceWake.model_validate(wake(client, rid, headers).json())
        assert body.woke and body.result.command == 'forward' and body.result.drive.axes == [0.5, 0.0, 0.0]
        assert reply(ws, send(ws, 'ping'))['ok']  # 전진은 화면이 A6 길로 보낸다: 서버는 아무것도 안 보냄
        rt.voice = Fake('헤이 풋홀드 악수해')
        body = C.VoiceWake.model_validate(wake(client, rid, headers).json())
        assert body.woke and body.result.command == body.result.action == 'Hello'
        rt.voice = Fake('헤이 풋홀드, 멈춰!')
        body = C.VoiceWake.model_validate(wake(client, rid, headers).json())
        assert body.result.command == 'stop' and body.result.stop_delivered is True
        receive(ag, 'stop')


def test_wake_gates(client, seeded, rt, monkeypatch):
    monkeypatch.setenv('FH_VOICE_WAKE_NAMES', '풋홀드')
    rid = seeded['robots']['mine']
    rt.voice = fake = Fake('헤이 풋홀드 멈춰')
    assert wake(client, rid, {}).status_code == 401
    assert wake(client, rid, bearer(seeded)).status_code in (401, 403)  # 에이전트 토큰은 사람 길을 못 쓴다
    login = client.post('/api/v1/auth/login', json={'username': 'one', 'password': 'fake-test-password', 'client': 'web'})
    assert wake(client, rid, {}).status_code == 403  # 웹은 CSRF 필요
    assert fake.calls == []
    assert wake(client, rid, {'x-fh-csrf': login.json()['csrf_token']}).json()['woke'] is True


A24 = Path(os.environ.get('FH_VOICE_A24_AUDIO', '/home/jay/data/foothold-app-final/voice-a24/audio'))


@pytest.mark.parametrize('name, woke, command', [
    ('wake', True, None), ('wake_oneshot_forward', True, 'forward'),
    ('no_wake_forward', False, None), ('no_wake_chat', False, None), ('other_name', False, None),
])
def test_real_stt_wake_on_recordings(name, woke, command):
    """녹음 한 토막 (앱이 끊어 보낼 크기) 을 서버 받아쓰기 그대로 → 이름 판정 → 명령."""
    from apps.agent.foothold_agent.voice.wake import match
    path = A24 / f'{name}.wav'
    if not path.exists():
        pytest.skip(f'녹음 파일 없음: {path}')
    t = V.Transcriber()
    try:
        t._load()
    except V.Unavailable as exc:
        pytest.skip(f'로컬 STT 없음: {exc}')
    text = t._run(path.read_bytes(), prompt='헤이 풋홀드. ' + V.PROMPT)
    hit = match(text, ['풋홀드'])
    assert (hit is not None) == woke, text
    if woke:
        assert V.parse(hit[1]) == command if len(hit[1]) >= 2 else command is None, text


# ---------------------------------------------------------------- 실기 설치 길 몸 명령 → 조종권 쥔 화면 하나 (11/30 app-lx 12:13)

def command(client, headers, body):
    return client.post('/api/v1/agent/voice/command', headers=headers, json=body)


FORWARD = {'command': 'forward', 'transcript': '앞으로 가'}


def spy_notices(rt, monkeypatch):
    sent = []
    original = rt.put

    def put(peer, body):
        if isinstance(body, dict) and isinstance(body.get('_notice'), dict) and body['_notice'].get('t') == 'voice_command':
            sent.append((peer, body))
        return original(peer, body)
    monkeypatch.setattr(rt, 'put', put)
    return sent


def test_body_command_without_a_lease_holder_is_refused_no_lease(client, seeded, rt, monkeypatch):
    from .test_realtime import screen
    sent = spy_notices(rt, monkeypatch)
    with agent(client, seeded), screen(client, app_token(client)):
        # 이동 · 자세 · 동작 (인사 · 기지개 등, 12/04 11:57) 은 서버 음성 주인 길. 재개 · 복귀는 쥔 화면이 없으면 no_lease 그대로
        response = command(client, bearer(seeded), {'command': 'resume', 'transcript': '재개'})
        assert response.status_code == 200, response.text
        assert C.AgentVoiceCommandResult.model_validate(response.json()) == C.AgentVoiceCommandResult(
            delivered=False, reason='no_lease')
    assert sent == []  # 조종권 없는 화면에는 아무것도 가지 않음


def test_body_command_goes_only_to_the_lease_holder_screen(client, seeded, rt, monkeypatch):
    from .test_realtime import receive, screen, take
    sent = spy_notices(rt, monkeypatch)
    rid = seeded['robots']['mine']
    headers = app_token(client)
    with agent(client, seeded) as ag, screen(client, headers) as holder, screen(client, headers) as other:
        lease = take(holder, ag, rid)
        # 풀린 로봇: 자세 명령도 지금 길 (쥔 화면). 잠긴 로봇의 자세 명령은 음성 주인 길 (아래 음성 우선 시험)
        from .test_realtime import state
        import time
        unlocked = state(3, stop_ref=rt.arbiter.robot(str(rid)).stop_ref)
        unlocked['latched'] = False
        ag.send_json(unlocked)
        for _ in range(40):
            if rt.agents[str(rid)].state.get('latched') is False:
                break
            time.sleep(0.05)
        before = rt.arbiter.robot(str(rid)).stop_ref
        # 이동 (앞으로 가 등) 은 12/04 01:59 부터 서버 음성 주인이 실행 (아래 음성 우선 시험). 자세 · 동작만 쥔 화면으로
        for said, cmd, posture in (('엎드려', 'lie_down', 'stand_down'), ('일어나', 'stand', 'stand_up')):
            assert command(client, bearer(seeded), {'command': cmd, 'transcript': said}).json()['delivered']
            assert receive(holder, 'voice_command')['result']['posture'] == posture
        for said, action in (('기지개', 'Stretch'), ('악수', 'Hello'), ('하트', 'Heart'), ('인사', 'Greet')):
            rt.voice = Fake(said)
            spoken = C.VoiceResult.model_validate(post(client, bearer(seeded)).json())
            assert (spoken.command, spoken.action) == (action, action)
            assert command(client, bearer(seeded), {'command': action, 'transcript': said}).json()['delivered']
            assert C.VoiceResult.model_validate(receive(holder, 'voice_command')['result']) == spoken
        # 화면 하나에만 (같은 사람의 다른 화면 연결에도 안 감) · 서버는 로봇에 보내지 않음 (STOP 도 없음)
        holder_peer = rt.screens[rt.arbiter.robots[str(rid)].holder.actor.connection]
        assert len(sent) == 6 and all(peer is holder_peer and body['_lease'] == lease for peer, body in sent)
        assert len(rt.screens) == 2  # 다른 화면 연결은 열려 있으나 받지 않음
        assert rt.arbiter.robot(str(rid)).stop_ref == before


def test_voice_command_gates_and_stop_status_are_not_forwarded(client, seeded, rt):
    assert command(client, {}, FORWARD).status_code == 401
    assert command(client, {'authorization': 'Bearer wrong'}, FORWARD).status_code == 403
    assert command(client, app_token(client), FORWARD).status_code == 403  # 사람 토큰은 이 길을 못 씀
    for bad in ({'command': 'stop', 'transcript': '멈춰'}, {'command': 'status', 'transcript': '상태'},
                {'command': 'forward'}, {'command': 'forward', 'transcript': 'x', 'axes': [9, 0, 0]},
                {'command': 'fly', 'transcript': 'x'},
                *({'command': name, 'transcript': name} for name in ('Dance1', 'Dance2', 'FrontJump', 'FreeJump'))):
        response = command(client, bearer(seeded), bad)
        assert response.status_code == 400 and response.json()['error']['code'] == 'VOICE_COMMAND_INVALID', bad
    big = client.post('/api/v1/agent/voice/command', headers={**bearer(seeded), 'content-type': 'application/json'},
                      content=b'{"command":"forward","transcript":"' + b'x' * 5000 + b'"}')
    assert big.status_code in (400, 413)


def test_voice_command_event_text_is_what_then_heard():
    """화면 규칙 「무엇 · 까닭」: 서버 틀은 로봇 이름 뒤에 에이전트 reason 을 그대로 잇는다 (음성: 없음)."""
    from apps.server.fh_server import event_messages as M
    params = {'time': '14:02', 'robot': 'Go2 X', 'reason': '음성으로 전진함 · 들은 말 앞으로 가'}
    assert M.render_ko('VOICE_COMMAND', params) == '14:02 Go2 X 음성으로 전진함 · 들은 말 앞으로 가'


# ---------------------------------------------------------------- 음성 우선 (팀장 12/04 01:20 · 01:22, 범위 (B))

def _post_in_thread(client, seeded, body):
    import threading
    box = {}
    thread = threading.Thread(target=lambda: box.update(r=command(client, bearer(seeded), body)))
    thread.start()
    return thread, box


def _pump(ag, frame, kind, predicate=lambda x: True, total=6.0, follow=True):
    """살아 있는 에이전트처럼 상태를 0.3 s 마다 다시 보내며 kind 틀을 기다린다 (3 s 조용하면 서버가 끊음).
    follow: 받은 cmd 를 applied 로 보고 (따르는 에이전트). False 면 applied 를 그대로 둔다 (출력을 버리는 에이전트)."""
    import json, time
    from .test_realtime import receive
    end = time.monotonic() + total
    while time.monotonic() < end:
        ag.send_json(frame)
        try:
            async def wait():
                import asyncio
                async with asyncio.timeout(.3):
                    while True:
                        packet = await ag._send_rx.receive()
                        ag._raise_on_close(packet)
                        body = json.loads(packet['text'])
                        if follow and body.get('t') == 'cmd' and 'applied' in frame:
                            frame['applied'] = list(body['axes'])
                        if body.get('t') == 'stop' and 'stop_seen' in frame:
                            frame['stop_seen'] = body['stop_ref']   # 설치 go2 처럼: 받은 넘김 STOP 을 출력 0 으로 받음
                        if body.get('t') == kind and predicate(body):
                            return body
            return ag.portal.call(wait)
        except TimeoutError:
            continue
    raise AssertionError(f'no {kind}')


def _state(gen, stop_ref, latched=True, **extra):
    from .test_realtime import state
    frame = state(gen, stop_ref=stop_ref)
    frame['latched'] = latched
    frame.update(extra)
    return frame


def _confirm_handover(ag, gen, latched=True):
    stop = _pump(ag, _state(gen, 0, latched), 'stop')   # stop_ref 0: 아직 넘김을 확인하지 않음
    return _pump(ag, _state(gen, stop['stop_ref'], latched), 'lease', lambda x: x.get('lease_id') is not None)['lease_id']


def _unlock_and_stand(ag, lease, gen):
    unlock = _pump(ag, _state(gen, gen - 1), 'unlock')
    assert unlock['lease_id'] == lease
    posture = _pump(ag, _state(gen, gen - 1, False), 'posture')
    assert posture['lease_id'] == lease and posture['action'] == 'stand_up'
    done = {'request_id': posture['request_id'], 'action': 'stand_up', 'status': 'SUCCEEDED', 'code': 'OK', 'sdk_code': None}
    return _state(gen, gen - 1, False, posture_result=done)


STAND = {'command': 'stand', 'transcript': '일어나'}


def test_system_latch_stand_voice_takes_lease_unlocks_stands_and_releases(client, seeded, rt):
    from .test_realtime import receive, state
    rid = str(seeded['robots']['mine'])
    with agent(client, seeded) as ag:
        ag.send_json(state(2))   # 시스템 잠금 (BOOT 등 · 사람 STOP 아님)
        thread, box = _post_in_thread(client, seeded, STAND)
        lease = _confirm_handover(ag, 3)
        assert rt.arbiter.robot(rid).holder.actor.display_name == '음성'
        done = _unlock_and_stand(ag, lease, 4)
        thread.join(10)
        assert box['r'].json() == {'delivered': True, 'reason': 'voice'}
        # 자세가 끝나면 원래 주인 (없음) 에게: 비움
        assert _pump(ag, done, 'lease')['lease_id'] is None
        assert rt.arbiter.robot(rid).holder is None


def test_human_stop_or_remote_blocks_voice_and_changes_nothing(client, seeded, rt):
    from .test_realtime import state
    rid = str(seeded['robots']['mine'])
    with agent(client, seeded) as ag:
        ag.send_json(state(2, latch_cause='user_stop'))
        import time
        for _ in range(40):
            if rt.agents[rid].state.get('latch_cause') == 'user_stop':
                break
            time.sleep(0.05)
        before = rt.arbiter.robot(rid).stop_ref
        assert command(client, bearer(seeded), STAND).json() == {'delivered': False, 'reason': 'latched'}
        assert command(client, bearer(seeded), FORWARD).json() == {'delivered': False, 'reason': 'latched'}
        frame = state(3)
        frame['latched'], frame['remote_held'] = False, True
        ag.send_json(frame)
        for _ in range(40):
            if rt.agents[rid].state.get('remote_held') is True:
                break
            time.sleep(0.05)
        assert command(client, bearer(seeded), STAND).json() == {'delivered': False, 'reason': 'remote_active'}
        r = rt.arbiter.robot(rid)
        assert r.holder is None and r.transfer is None and r.stop_ref == before


def test_app_holder_latched_voice_wins_notifies_and_gives_back(client, seeded, rt):
    from .test_realtime import receive, screen, take
    rid = str(seeded['robots']['mine'])
    with agent(client, seeded) as ag, screen(client, app_token(client)) as holder:
        first = take(holder, ag, rid)
        person = rt.arbiter.robot(rid).holder.actor
        thread, box = _post_in_thread(client, seeded, STAND)
        lease = _confirm_handover(ag, 4)
        assert receive(holder, 'lease', predicate=lambda x: x.get('cause') == 'voice_takeover', timeout=1)
        done = _unlock_and_stand(ag, lease, 5)
        thread.join(10)
        assert box['r'].json() == {'delivered': True, 'reason': 'voice'}
        done['stop_ref'] = 0
        stop = _pump(ag, done, 'stop')
        back = _pump(ag, _state(5, stop['stop_ref'], False), 'lease', lambda x: x.get('lease_id') is not None)['lease_id']   # 끝나면 같은 사람에게 돌려줌 (평소 넘김)
        assert back not in (first, lease) and rt.arbiter.robot(rid).holder.actor == person


def test_system_latch_forward_voice_drives_then_gives_back(client, seeded, rt):
    # 팀장 12/04 01:59: 「앞으로 가」 도 시스템 잠금이면 풀고 첫 0 뒤 허용표 값 (1.5 m/s · 1.5 s) 으로 cmd, 끝나면 비움
    rid = str(seeded['robots']['mine'])
    with agent(client, seeded) as ag:
        thread, box = _post_in_thread(client, seeded, FORWARD)
        lease = _confirm_handover(ag, 3)
        unlock = _pump(ag, _state(4, 3), 'unlock')
        assert unlock['lease_id'] == lease
        moving = _state(4, 3, False)
        first = _pump(ag, moving, 'cmd')
        assert first['lease_id'] == lease and first['axes'] == [0, 0, 0]   # 첫 0 (에이전트 need_neutral)
        cmd = _pump(ag, moving, 'cmd', lambda x: any(x['axes']))
        assert cmd['lease_id'] == lease and cmd['axes'] == [1.5, 0.0, 0.0] and cmd['seq'] > first['seq']
        thread.join(10)
        assert box['r'].json() == {'delivered': True, 'reason': 'voice'}
        # 끝나면 비움 (끝의 0 은 7 종 연달아 시험 · Codex 재현이 본다. 부하가 크면 0 틀보다 조종권 만료가 먼저 올 수 있다)
        back = _pump(ag, moving, 'lease', total=8)
        assert back['lease_id'] is None and rt.arbiter.robot(rid).holder is None


def test_voice_stop_while_driving_sends_no_more_motion(client, seeded, rt):
    # 이동 중 음성 「정지」 (에이전트가 로봇 안에서 잠금) · 사용자 STOP: 다음 틀부터 움직임 cmd 없음
    import time
    rid = str(seeded['robots']['mine'])
    with agent(client, seeded) as ag:
        thread, box = _post_in_thread(client, seeded, {'command': 'turn_around', 'transcript': '뒤로 돌아'})
        _confirm_handover(ag, 3)
        _pump(ag, _state(4, 3), 'unlock')
        _pump(ag, _state(4, 3, False), 'cmd', lambda x: any(x['axes']))
        thread.join(10)
        stopped = _state(5, 3, True, latch_cause='user_stop')   # 음성 정지 = 에이전트 잠금 (cause user_stop)
        ag.send_json(stopped)
        time.sleep(0.3)
        seen = []
        end = time.monotonic() + 1.0
        while time.monotonic() < end:
            try:
                seen.append(_pump(ag, stopped, 'cmd', total=0.3))
            except AssertionError:
                pass
        assert not any(any(c['axes']) for c in seen), seen


# 에이전트 서버 조종 허용표 (foothold_agent/go2_direct/sink.py SERVER_ALLOWED, MAX_TURN_RATE 2.5) 의 사본.
AGENT_ALLOWED = ({(0., 0., 0.), (1.5, 0., 0.), (-1.5, 0., 0.), (0., 1., 0.), (0., -1., 0.)}
                 | {(vx, 0., wz) for vx in (0., 1.5) for wz in (-2.5, -.5, .5, 2.5)})


def test_voice_drives_stay_inside_the_agent_table():
    # Codex 12/04 2 차 반려 1: 0.5 · 0.3 · 0.8 은 첫 틀에서 command_outside_table 로 잠김
    from apps.server.fh_server import agent_voice as A
    assert set(A.DRIVES) == set(V.DRIVES)
    for command, (axes, seconds) in A.DRIVES.items():
        assert tuple(float(x) for x in axes) in AGENT_ALLOWED and any(axes) and 1 <= seconds <= 7, command


def test_user_stop_cuts_voice_drive_even_if_agent_latch_report_is_late(client, seeded, rt):
    # Codex 12/04 2 차 반려 2: 앱 STOP 뒤 에이전트 잠금 보고가 늦어도 (여기서는 계속 latched False) 0 아닌 틀 없음
    import time
    from .test_realtime import reply, screen, send
    rid = str(seeded['robots']['mine'])
    with agent(client, seeded) as ag, screen(client, app_token(client)) as ws:
        thread, box = _post_in_thread(client, seeded, {'command': 'turn_around', 'transcript': '뒤로 돌아'})
        _confirm_handover(ag, 3)
        _pump(ag, _state(4, 3), 'unlock')
        moving = _state(4, 3, False)
        _pump(ag, moving, 'cmd', lambda x: any(x['axes']))
        thread.join(10)
        assert reply(ws, send(ws, 'stop', rid))['ok']
        _pump(ag, moving, 'stop', lambda x: x.get('cause') == 'user_stop', total=2)
        seen, end = [], time.monotonic() + 1.0
        while time.monotonic() < end:
            try:
                seen.append(_pump(ag, moving, 'cmd', total=0.3))
            except AssertionError:
                pass
        assert not any(any(c['axes']) for c in seen), seen
        assert not rt.__dict__.get('voice_stops', {}).get(rid)


@pytest.mark.parametrize('times', [2, 3])
def test_voice_drives_in_a_row_on_an_unlatched_go2(client, seeded, rt, times):
    # 팀장 12/04 02:37: 「앞으로 가」 다음 「돌아」 처럼 연달아 말해도 refused 없음. 잠기지 않은 go2 는 넘김 STOP 의
    # stop_ref 를 돌려주지 않는다 (stop_ref 0 · 출력 0 만 보고): 음성 넘김은 출력 0 보고로 받는다.
    rid = str(seeded['robots']['mine'])
    idle = _state(4, 0, False, stop_seen=0)
    words = [FORWARD, {'command': 'turn_left', 'transcript': '왼쪽으로 돌아'}, {'command': 'back', 'transcript': '뒤로 가'}]
    with agent(client, seeded) as ag:
        ag.send_json(idle)
        for body in words[:times]:
            thread, box = _post_in_thread(client, seeded, body)
            lease = _pump(ag, idle, 'lease', lambda x: x.get('lease_id') is not None)['lease_id']
            axes = __import__('apps.server.fh_server.agent_voice', fromlist=['DRIVES']).DRIVES[body['command']][0]
            cmd = _pump(ag, idle, 'cmd', lambda x: any(x['axes']))
            assert cmd['lease_id'] == lease and cmd['axes'] == axes
            thread.join(10)
            assert box['r'].json() == {'delivered': True, 'reason': 'voice'}, body
            assert _pump(ag, idle, 'lease', total=10)['lease_id'] is None
        assert rt.arbiter.robot(rid).holder is None


def test_user_stop_still_blocks_voice_handover_on_unlatched_report(client, seeded, rt):
    # 사람 STOP 은 여전히 음성이 못 넘겨받는다 (잠금 보고 전이어도 서버 r.user_stop 으로 거절)
    from .test_realtime import reply, screen, send
    rid = str(seeded['robots']['mine'])
    with agent(client, seeded) as ag, screen(client, app_token(client)) as ws:
        ag.send_json(_state(4, 0, False))
        assert reply(ws, send(ws, 'stop', rid))['ok']
        assert command(client, bearer(seeded), FORWARD).json() == {'delivered': False, 'reason': 'latched'}
        assert rt.arbiter.robot(rid).holder is None


def test_screen_take_after_voice_drive_on_an_unlatched_go2(client, seeded, rt):
    # 팀장 12/04 03:09 「조종 시작해도 바로 연결 해제」: 음성 이동 뒤 (잠기지 않음 · 주인 없음) 화면 조종 시작.
    # 잠기지 않은 go2 는 넘김 STOP 의 stop_ref 를 돌려주지 않는다 (stop_ref 0 · 출력 0 만): 그래도 화면이 받는다.
    from .test_realtime import receive, reply, screen, send
    rid = str(seeded['robots']['mine'])
    idle = _state(4, 0, False, stop_seen=0)
    with agent(client, seeded) as ag, screen(client, app_token(client)) as ws:
        ag.send_json(idle)
        thread, box = _post_in_thread(client, seeded, FORWARD)
        _pump(ag, idle, 'cmd', lambda x: any(x['axes']))
        thread.join(10)
        assert _pump(ag, idle, 'lease', total=10)['lease_id'] is None
        assert reply(ws, send(ws, 'lease.take', rid))['ok']
        lease = _pump(ag, idle, 'lease', lambda x: x.get('lease_id') is not None, total=3)['lease_id']
        assert receive(ws, 'lease', predicate=lambda x: x.get('lease_id') == lease)['lease_id'] == lease
        assert rt.arbiter.robot(rid).holder.actor.connection != 'voice:' + rid


def test_voice_gives_the_lease_back_to_the_screen_on_an_unlatched_go2(client, seeded, rt):
    # 화면이 쥔 잠기지 않은 go2 에 음성 「앞으로 가」: 음성이 가져가 움직이고 끝나면 같은 화면에 돌려준다
    from .test_realtime import receive, reply, screen, send
    rid = str(seeded['robots']['mine'])
    idle = _state(4, 0, False, stop_seen=0)
    with agent(client, seeded) as ag, screen(client, app_token(client)) as ws:
        ag.send_json(idle)
        assert reply(ws, send(ws, 'lease.take', rid))['ok']
        first = _pump(ag, idle, 'lease', lambda x: x.get('lease_id') is not None, total=3)['lease_id']
        person = rt.arbiter.robot(rid).holder.actor
        thread, box = _post_in_thread(client, seeded, FORWARD)
        voice_lease = _pump(ag, idle, 'lease', lambda x: x.get('lease_id') not in (None, first), total=4)['lease_id']
        _pump(ag, idle, 'cmd', lambda x: any(x['axes']) and x['lease_id'] == voice_lease)
        thread.join(10)
        assert box['r'].json() == {'delivered': True, 'reason': 'voice'}
        back = _pump(ag, idle, 'lease', lambda x: x.get('lease_id') not in (None, first, voice_lease), total=10)['lease_id']
        assert receive(ws, 'lease', predicate=lambda x: x.get('lease_id') == back, timeout=3)['lease_id'] == back
        assert rt.arbiter.robot(rid).holder.actor == person



def test_pre_stop_zero_report_does_not_grant_a_screen_takeover(client, seeded, rt):
    # Codex 12/04 3 차 반려 1: 새 화면의 조종 시작 뒤 에이전트가 넘김 STOP 을 받기 전에 보낸 0 보고 (stop_seen 옛 값) 로는
    # 넘기지 않는다. STOP 을 출력 0 으로 받은 stop_seen 이 오면 넘긴다.
    from .test_realtime import receive, reply, screen, send
    rid = str(seeded['robots']['mine'])
    with agent(client, seeded) as ag, screen(client, app_token(client)) as old, screen(client, app_token(client, 'admin')) as new:
        idle = _state(4, 0, False, stop_seen=0)
        ag.send_json(idle)
        assert reply(old, send(old, 'lease.take', rid))['ok']
        _pump(ag, idle, 'lease', lambda x: x.get('lease_id') is not None, total=3)
        seen = idle['stop_seen']
        r = rt.arbiter.robot(rid)
        assert reply(new, send(new, 'lease.take', rid))['ok']
        assert r.holder is None and r.transfer is not None and r.transfer.stop_ref != seen
        stale = dict(idle, stop_seen=seen)   # STOP 을 받기 전 보고 (잠기지 않음 · 출력 0 · stop_ref 0)
        import time
        for _ in range(5):
            ag.send_json(stale)
            time.sleep(0.05)
        assert r.holder is None and r.transfer is not None
        lease = _pump(ag, dict(idle), 'lease', lambda x: x.get('lease_id') is not None, total=3)['lease_id']
        assert receive(new, 'lease', predicate=lambda x: x.get('lease_id') == lease)['lease_id'] == lease


def test_new_voice_drive_takes_over_a_running_one(client, seeded, rt):
    # Codex 12/04 3 차 반려 2 · 팀장 「새 음성 명령은 늘 따른다」: 뒤로 돌기 중 「앞으로 가」 는 같은 고리가 이어받아
    # 전진을 끝까지 (1.5 s, 약 30 틀) 보내고 그 뒤 한 번만 돌려준다.
    from apps.server.fh_server import agent_voice as A
    rid = str(seeded['robots']['mine'])
    idle = _state(4, 0, False, stop_seen=0)
    with agent(client, seeded) as ag:
        ag.send_json(idle)
        thread, box = _post_in_thread(client, seeded, {'command': 'turn_around', 'transcript': '뒤로 돌아'})
        first = _pump(ag, idle, 'cmd', lambda x: any(x['axes']))
        thread.join(10)
        thread, box2 = _post_in_thread(client, seeded, FORWARD)
        thread.join(10)
        assert box2['r'].json() == {'delivered': True, 'reason': 'voice'}
        import time
        end = time.monotonic() + 4
        seen = []
        while time.monotonic() < end:
            try:
                frame = _pump(ag, idle, 'cmd', total=0.3)
                seen.append(frame)
            except AssertionError:
                if rt.arbiter.robot(rid).holder is None:
                    break
        forward = [f for f in seen if f['axes'] == A.DRIVES['forward'][0]]
        assert len(forward) >= int(A.DRIVES['forward'][1] / A.DRIVE_TICK_S) - 3, len(forward)
        assert all(f['lease_id'] == first['lease_id'] for f in seen)
        assert [f['seq'] for f in seen] == sorted({f['seq'] for f in seen})
        assert rt.arbiter.robot(rid).holder is None and not rt.__dict__.get('voice_jobs', {}).get(rid)


def test_remote_stick_ends_voice_drive_and_gives_the_lease_up(client, seeded, rt):
    # Codex 12/04 3 차 반려 3 · 팀장 위계 리모컨 > 사람 STOP > 음성: 설치 go2 가 막대 움직임 (remote_stick) 을 알리면
    # 서버 음성 이동은 다음 틀부터 0 아닌 틀을 보내지 않고 조종권을 내놓는다. 막대를 쥔 동안 새 음성 이동은 remote_active.
    import time
    rid = str(seeded['robots']['mine'])
    idle = _state(4, 0, False, stop_seen=0)
    with agent(client, seeded) as ag:
        ag.send_json(idle)
        thread, box = _post_in_thread(client, seeded, {'command': 'turn_around', 'transcript': '뒤로 돌아'})
        _pump(ag, idle, 'cmd', lambda x: any(x['axes']))
        thread.join(10)
        held = dict(idle, remote_stick=True)
        ag.send_json(held)
        time.sleep(0.15)
        seen, end = [], time.monotonic() + 0.8
        while time.monotonic() < end:
            try:
                seen.append(_pump(ag, held, 'cmd', total=0.2))
            except AssertionError:
                pass
        assert not any(any(c['axes']) for c in seen), seen
        assert rt.arbiter.robot(rid).holder is None
        assert command(client, bearer(seeded), FORWARD).json() == {'delivered': False, 'reason': 'remote_active'}


def test_next_voice_drive_during_the_end_settle_runs_its_whole_time(client, seeded, rt):
    # Codex 12/04 4 차 반려 1: 앞 이동의 끝 0 뒤 정지 대기 (0.3 s) 중에 온 다음 이동은 바로 시작해 제 시간 끝까지 간다
    import time
    from apps.server.fh_server import agent_voice as A
    rid = str(seeded['robots']['mine'])
    idle = _state(4, 0, False, stop_seen=0)
    with agent(client, seeded) as ag:
        ag.send_json(idle)
        thread, box = _post_in_thread(client, seeded, FORWARD)
        _pump(ag, idle, 'cmd', lambda x: any(x['axes']))
        thread.join(10)
        _pump(ag, idle, 'cmd', lambda x: not any(x['axes']), total=4)   # 앞 이동의 끝 0: 지금 정지 대기 중
        asked = time.monotonic()
        thread, box = _post_in_thread(client, seeded, {'command': 'turn_left', 'transcript': '왼쪽으로 돌아'})
        first = _pump(ag, idle, 'cmd', lambda x: x['axes'] == A.DRIVES['turn_left'][0], total=2)
        late = time.monotonic() - asked
        thread.join(10)
        assert box['r'].json() == {'delivered': True, 'reason': 'voice'}
        turns = [first]
        while True:
            try:
                frame = _pump(ag, idle, 'cmd', total=0.5)
            except AssertionError:
                break
            if frame['axes'] != A.DRIVES['turn_left'][0]:
                break
            turns.append(frame)
        assert late < 0.2, late
        assert len(turns) >= int(A.DRIVES['turn_left'][1] / A.DRIVE_TICK_S) - 4, len(turns)


@pytest.mark.parametrize('applies', [False, True])
def test_voice_drive_resends_a_neutral_when_the_agent_keeps_output_zero(client, seeded, rt, applies):
    # Codex 12/04 4 차 합치기: 자동 잠금 가지는 내부 정지 동안 latched=false 로 보고하고 풀린 뒤 새 중립 전까지 비영을
    # 버린다. applied 0 이 DRIVE_REARM_S 이어지면 중립을 다시 보낸다 (못 간 시간은 돌려주지 않음). 따르는 에이전트에는 중간 0 이 없다
    from apps.server.fh_server import agent_voice as A
    idle = _state(4, 0, False, stop_seen=0, applied=[0, 0, 0])
    with agent(client, seeded) as ag:
        ag.send_json(idle)
        thread, box = _post_in_thread(client, seeded, FORWARD)
        _pump(ag, idle, 'cmd', lambda x: any(x['axes']), follow=applies)
        thread.join(10)
        assert box['r'].json() == {'delivered': True, 'reason': 'voice'}
        frames = []
        while True:
            try:
                frame = _pump(ag, idle, 'cmd', total=0.5, follow=applies)
            except AssertionError:
                break
            frames.append(frame['axes'])
        moving = [i for i, axes in enumerate(frames) if any(axes)]
        inner = [i for i, axes in enumerate(frames) if not any(axes) and moving and i < moving[-1]]
        if applies:
            assert not inner, frames
        else:
            assert inner, frames   # 비영 사이에 중립을 다시 보냄
            assert len(moving) <= int(A.DRIVES['forward'][1] / A.DRIVE_TICK_S) + 1, len(moving)  # 명령 시간을 넘지 않음


def test_short_zero_report_never_stretches_a_voice_drive_past_its_time(client, seeded, rt):
    # Codex 합친 판 반려 1: 움직이던 중 applied 0 보고가 잠깐 (0.1 s) 와도 음성 이동은 명령 시간을 넘지 않는다
    import time
    from apps.server.fh_server import agent_voice as A
    idle = _state(4, 0, False, stop_seen=0)
    with agent(client, seeded) as ag:
        ag.send_json(idle)
        thread, box = _post_in_thread(client, seeded, FORWARD)
        _pump(ag, idle, 'cmd', lambda x: any(x['axes']))
        started = time.monotonic()
        thread.join(10)
        moving, last = 1, started
        while True:
            short = 15 <= moving < 17   # 비영 12 틀 넘게 낸 뒤 약 0.1 s 동안만 applied 0
            if short:
                idle['applied'] = [0, 0, 0]
            try:
                frame = _pump(ag, idle, 'cmd', total=0.5, follow=not short)
            except AssertionError:
                break
            if any(frame['axes']):
                moving += 1
                last = time.monotonic()
        assert box['r'].json() == {'delivered': True, 'reason': 'voice'}
        assert last - started <= A.DRIVES['forward'][1] + 0.1, last - started
        assert moving <= int(A.DRIVES['forward'][1] / A.DRIVE_TICK_S) + 1, moving


def test_stand_voice_on_a_screen_held_lying_go2_stands_through_the_voice_lease(client, seeded, rt):
    # Codex 합친 판 반려 2 · 팀장 02:38: 음성은 이동 · 동작 명령을 따른다. 화면이 쥔 잠기지 않은 엎드린 go2 에도 「일어나」 는
    # 서버 음성 주인이 잠깐 쥐고 자세를 보내며, 끝나면 같은 화면에 돌려준다 (화면에 voice_command 로 넘기지 않는다)
    from .test_realtime import receive, reply, screen, send
    rid = str(seeded['robots']['mine'])
    idle = _state(4, 0, False, stop_seen=0)
    with agent(client, seeded) as ag, screen(client, app_token(client)) as ws:
        ag.send_json(idle)
        assert reply(ws, send(ws, 'lease.take', rid))['ok']
        first = _pump(ag, idle, 'lease', lambda x: x.get('lease_id') is not None, total=3)['lease_id']
        person = rt.arbiter.robot(rid).holder.actor
        thread, box = _post_in_thread(client, seeded, STAND)
        posture = _pump(ag, idle, 'posture', total=6)
        assert posture['action'] == 'stand_up' and posture['lease_id'] != first
        assert rt.arbiter.robot(rid).holder.actor.display_name == '음성'
        thread.join(10)
        assert box['r'].json() == {'delivered': True, 'reason': 'voice'}
        done = dict(idle, posture_result={'request_id': posture['request_id'], 'action': 'stand_up',
                                          'status': 'SUCCEEDED', 'code': 'OK', 'sdk_code': None})
        back = _pump(ag, done, 'lease', lambda x: x.get('lease_id') not in (None, first, posture['lease_id']), total=10)
        assert receive(ws, 'lease', predicate=lambda x: x.get('lease_id') == back['lease_id'], timeout=3)
        assert rt.arbiter.robot(rid).holder.actor == person


def test_admin_recall_during_voice_stand_returns_to_the_original_screen(client, seeded, rt):
    # Codex 합친 판 2 차 반려 1: 음성 자세 중에도 사람의 인수 (총괄 회수) 는 음성보다 앞선다 (자세는 멈춤). 총괄의
    # 「돌려주기」 는 음성 주인이 아니라 음성이 잠깐 쥐기 전의 원래 화면 사람에게 간다
    from .test_realtime import reply, screen, send
    rid = str(seeded['robots']['mine'])
    idle = _state(4, 0, False, stop_seen=0)
    with agent(client, seeded) as ag, screen(client, app_token(client)) as ws, \
            screen(client, app_token(client, 'admin')) as boss:
        ag.send_json(idle)
        assert reply(ws, send(ws, 'lease.take', rid))['ok']
        first = _pump(ag, idle, 'lease', lambda x: x.get('lease_id') is not None, total=3)['lease_id']
        person = rt.arbiter.robot(rid).holder.actor
        thread, box = _post_in_thread(client, seeded, STAND)
        posture = _pump(ag, idle, 'posture', total=6)
        assert rt.arbiter.robot(rid).holder.actor.display_name == '음성'
        assert reply(boss, send(boss, 'lease.recall', rid))['ok']
        taken = _pump(ag, idle, 'lease', lambda x: x.get('lease_id') not in (None, first, posture['lease_id']), total=6)
        admin = rt.arbiter.robot(rid).holder.actor
        assert admin.role == 'ORG_ADMIN' and taken['lease_id'] == rt.arbiter.robot(rid).holder.lease_id
        failed = dict(idle, posture_result={'request_id': posture['request_id'], 'action': 'stand_up',
                                            'status': 'FAILED', 'code': 'LEASE_CHANGED', 'sdk_code': None})
        thread.join(10)
        assert box['r'].json() == {'delivered': True, 'reason': 'voice'}
        ag.send_json(failed)
        assert rt.arbiter.robot(rid).holder.actor == admin   # 음성이 끝나도 총괄 것을 건드리지 않음
        assert reply(boss, send(boss, 'lease.return', rid))['ok']
        back = _pump(ag, failed, 'lease', lambda x: x.get('lease_id') not in (None, first, posture['lease_id'], taken['lease_id']), total=6)
        r = rt.arbiter.robot(rid)
        assert r.holder is not None and r.holder.actor == person and r.holder.lease_id == back['lease_id']


def test_brief_nonzero_report_between_send_ticks_restarts_the_neutral_timer(client, seeded, rt):
    # Codex 합친 판 2 차 반려 2: 두 송신 주기 사이에 받은 비영 보고도 applied 0 연속 시간을 처음부터 다시 잰다
    import time
    from apps.server.fh_server import agent_voice as A
    idle = _state(4, 0, False, stop_seen=0)
    with agent(client, seeded) as ag:
        ag.send_json(idle)
        thread, box = _post_in_thread(client, seeded, FORWARD)
        _pump(ag, idle, 'cmd', lambda x: any(x['axes']))
        for _ in range(8):
            _pump(ag, idle, 'cmd', total=0.5)   # 따르는 에이전트: applied 비영
        idle['applied'] = [0, 0, 0]
        zero_at, blip_at, neutrals = time.monotonic(), None, []
        while True:
            now = time.monotonic()
            if blip_at is None and now - zero_at >= 0.35:
                ag.send_json(dict(idle, applied=list(A.DRIVES['forward'][0])))   # 주기 사이 비영 한 번
                ag.send_json(idle)
                blip_at = time.monotonic()
            try:
                frame = _pump(ag, idle, 'cmd', total=0.06, follow=False)
            except AssertionError:
                if now - zero_at > 2.5:
                    break
                continue
            if not any(frame['axes']):
                neutrals.append(time.monotonic())
                if len(neutrals) >= 1:
                    break
        thread.join(10)
        assert blip_at is not None and neutrals, neutrals
        assert neutrals[0] - blip_at >= A.DRIVE_REARM_S - 0.06, (neutrals[0] - zero_at, blip_at - zero_at)


def test_voice_motion_frame_held_in_the_send_queue_past_its_deadline_is_dropped(client, seeded, rt):
    # Codex 합친 판 3 차 반려: 송신 대기 (send_lock) 가 마감을 넘기면 마감 전에 큐에 든 비영 틀이 마감 뒤에 나갔다.
    # 송신 직전 관문에서 마감을 다시 보고 버린다 (뒤따르는 끝 0 은 그대로 나간다)
    import asyncio, time
    rid = str(seeded['robots']['mine'])
    idle = _state(4, 0, False, stop_seen=0)
    with agent(client, seeded) as ag:
        ag.send_json(idle)
        thread, box = _post_in_thread(client, seeded, FORWARD)
        _pump(ag, idle, 'cmd', lambda x: any(x['axes']))
        deadline = rt.voice_jobs[rid]['end']
        peer = rt.agents[rid]

        async def hold_the_send_lock():
            await asyncio.sleep(max(0, deadline - time.monotonic() - .12))
            async with peer.send_lock:
                await asyncio.sleep(max(0, deadline - time.monotonic() + .065))
        held = ag.portal.start_task_soon(hold_the_send_lock)
        late, ended = [], False
        while True:
            try:
                frame = _pump(ag, idle, 'cmd', total=0.5)
            except AssertionError:
                break
            if any(frame['axes']) and time.monotonic() > deadline + .03:
                late.append((round(time.monotonic() - deadline, 3), frame['seq']))
            if not any(frame['axes']) and time.monotonic() > deadline:
                ended = True
        held.result(5)
        thread.join(10)
        assert box['r'].json() == {'delivered': True, 'reason': 'voice'}
        assert not late, late
        assert ended


def test_remote_stick_drops_a_queued_voice_frame_at_the_last_send_gate(client, seeded, rt):
    # Codex 12/04 4 차 반려 2: 큐에 든 음성 이동 틀은 remote_stick 처리 뒤 송신 직전 관문에서 버린다 (화면 틀은 그대로)
    rid = str(seeded['robots']['mine'])
    idle = _state(4, 0, False, stop_seen=0)
    with agent(client, seeded) as ag:
        ag.send_json(idle)
        thread, box = _post_in_thread(client, seeded, {'command': 'turn_around', 'transcript': '뒤로 돌아'})
        cmd = _pump(ag, idle, 'cmd', lambda x: any(x['axes']))
        thread.join(10)
        peer = rt.agents[rid]
        frame = {'t': 'cmd', 'lease_id': cmd['lease_id'], 'seq': cmd['seq'] + 50, 'axes': [0.0, 0.0, 0.5]}
        assert rt.blocked_agent_control(peer, dict(frame)) is False or peer.state.get('remote_stick') is not True
        peer.state['remote_stick'] = True
        assert rt.blocked_agent_control(peer, dict(frame)) is True
        assert rt.blocked_agent_control(peer, dict(frame, axes=[0, 0, 0])) is False   # 0 은 막지 않음
        peer.state['remote_stick'] = None


def test_legacy_agent_without_stop_seen_keeps_the_screen_route(client, seeded, rt):
    # Codex 12/04 4 차 반려 3: 옛 에이전트 (stop_seen 없음 · Jetson 41073e3a1) 의 잠기지 않은 화면 조종권 로봇에 음성 이동은
    # 지금처럼 쥔 화면에 전달하고 조종권을 건드리지 않는다 (서버만 먼저 올려도 화면 조종이 깨지지 않음).
    from .test_realtime import receive, screen, take
    rid = str(seeded['robots']['mine'])
    with agent(client, seeded) as ag, screen(client, app_token(client)) as ws:
        lease = take(ws, ag, rid)
        ag.send_json(_state(4, 0, False))   # 옛 에이전트: stop_seen 칸 없음
        import time
        for _ in range(40):
            if rt.agents[rid].state.get('latched') is False:
                break
            time.sleep(0.05)
        before = rt.arbiter.robot(rid).holder
        assert command(client, bearer(seeded), FORWARD).json() == {'delivered': True, 'reason': None}
        frame = receive(ws, 'voice_command')
        assert frame['lease_id'] == lease
        after = rt.arbiter.robot(rid).holder
        assert after is not None and after.lease_id == before.lease_id and rt.arbiter.robot(rid).transfer is None

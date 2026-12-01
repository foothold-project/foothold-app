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
        response = command(client, bearer(seeded), FORWARD)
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
        before = rt.arbiter.robot(str(rid)).stop_ref
        response = command(client, bearer(seeded), FORWARD)
        assert response.json() == {'delivered': True, 'reason': None}
        frame = C.ScreenVoiceCommand.model_validate(receive(holder, 'voice_command'))
        assert str(frame.robot) == str(rid) and frame.lease_id == lease
        assert frame.result.command == 'forward' and frame.result.drive.axes == [0.5, 0.0, 0.0]
        assert frame.result.transcript == '앞으로 가'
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
        assert len(sent) == 7 and all(peer is holder_peer and body['_lease'] == lease for peer, body in sent)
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

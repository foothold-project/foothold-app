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


def test_agent_voice_parses_after_the_wake_name(client, seeded, rt, monkeypatch):
    # Codex 7 차 P2: 이름 (별명) 에 명령 낱말이 있어도 이름을 뺀 뒤 명령을 고른다. 받아쓰기에 이름을 알려 준다.
    monkeypatch.setenv('FH_VOICE_WAKE_NAMES', '전진이')
    with agent(client, seeded):
        for text, command in (('헤이 전진이', None), ('헤이 전진이 멈춰', 'stop'), ('헤이 전진이 뒤로 가', 'back')):
            rt.voice = fake = Fake(text)
            body = C.VoiceResult.model_validate(post(client, bearer(seeded)).json())
            assert (body.transcript, body.command) == (text, command)
            assert '헤이 전진이.' in fake.prompt


def test_agent_voice_uses_the_robot_side_wake_names(client, seeded, rt):
    # Codex 8 차 P2: 로봇이 깨움에 쓰는 이름 (X-FH-Voice-Names) 으로 이름을 빼고 명령을 고른다.
    from urllib.parse import quote
    with agent(client, seeded):
        rt.voice = fake = Fake('헤이 전진이 뒤로 가')
        response = client.post('/api/v1/agent/voice', content=b'RIFF0000WAVE',
                               headers={**bearer(seeded), 'content-type': 'audio/wav', 'x-fh-voice-names': quote('전진이')})
        body = C.VoiceResult.model_validate(response.json())
        assert body.command == 'back' and '헤이 전진이.' in fake.prompt


def test_follow_up_command_keeps_a_name_like_word(client, seeded, rt, monkeypatch):
    # Codex 9 차 P2: 「헤이」 없이 따로 한 명령은 이름을 빼지 않는다 (별명이 「전진」 이어도 전진).
    monkeypatch.setenv('FH_VOICE_WAKE_NAMES', '전진')
    with agent(client, seeded):
        rt.voice = Fake('전진')
        assert C.VoiceResult.model_validate(post(client, bearer(seeded)).json()).command == 'forward'


def test_one_shot_command_without_hey_drops_the_name(client, seeded, rt, monkeypatch):
    # Codex 10 차 P2: 「헤이」 없이 이름으로 시작한 한숨 명령도 이름을 뺀 뒤 고른다 (이름에 명령 낱말이 있어도).
    monkeypatch.setenv('FH_VOICE_WAKE_NAMES', '전진이')
    with agent(client, seeded):
        rt.voice = Fake('전진이 뒤로 가')
        assert C.VoiceResult.model_validate(post(client, bearer(seeded)).json()).command == 'back'


def test_follow_up_that_is_a_whole_command_keeps_an_alias_word(client, seeded, rt, monkeypatch):
    # Codex 11 차 P2: 별명이 「왼쪽으로」 여도 깨운 뒤 「왼쪽으로 돌아」 는 왼쪽 (통째로 명령이면 이름을 빼지 않음).
    monkeypatch.setenv('FH_VOICE_WAKE_NAMES', '왼쪽으로')
    with agent(client, seeded):
        rt.voice = Fake('왼쪽으로 돌아')
        assert C.VoiceResult.model_validate(post(client, bearer(seeded)).json()).command == 'turn_left'


def test_robot_says_where_the_utterance_sits(client, seeded, rt, monkeypatch):
    # Codex 15 차 P2: 로봇이 한숨 말이라고 알리면 (0) 별명 「정지봇」 을 빼고 「앞으로 가」. 깨운 뒤 말 (1) 이면 빼지 않음.
    monkeypatch.setenv('FH_VOICE_WAKE_NAMES', '정지봇,왼쪽으로')
    with agent(client, seeded):
        for text, followup, command in (('정지봇 앞으로 가', '0', 'forward'), ('왼쪽으로 돌아', '1', 'turn_left'),
                                        ('왼쪽으로 돌아', '0', 'turn_around')):
            rt.voice = Fake(text)
            response = client.post('/api/v1/agent/voice', content=b'RIFF0000WAVE',
                                   headers={**bearer(seeded), 'content-type': 'audio/wav', 'x-fh-voice-followup': followup})
            assert C.VoiceResult.model_validate(response.json()).command == command, (text, followup)


def test_explicit_wake_prefix_is_stripped_even_in_a_follow_up(client, seeded, rt, monkeypatch):
    # Codex 16 차 P2: 깨운 뒤라도 「헤이 정지봇 앞으로 가」 로 다시 부르면 이름을 빼고 앞으로 (정지 아님).
    monkeypatch.setenv('FH_VOICE_WAKE_NAMES', '정지봇')
    with agent(client, seeded):
        rt.voice = Fake('헤이 정지봇 앞으로 가')
        response = client.post('/api/v1/agent/voice', content=b'RIFF0000WAVE',
                               headers={**bearer(seeded), 'content-type': 'audio/wav', 'x-fh-voice-followup': '1'})
        assert C.VoiceResult.model_validate(response.json()).command == 'forward'


def test_follow_up_with_a_misheard_greeting_still_drops_the_name(client, seeded, rt):
    # Codex 18 차 P2: 깨운 뒤 다시 부른 말을 받아쓰기가 「비이 풋홀드 앞으로 가」 로 적어도 이름을 빼고 앞으로.
    from urllib.parse import quote
    with agent(client, seeded):
        rt.voice = Fake('비이 풋홀드 앞으로 가')
        response = client.post('/api/v1/agent/voice', content=b'RIFF0000WAVE',
                               headers={**bearer(seeded), 'content-type': 'audio/wav', 'x-fh-voice-followup': '1',
                                        'x-fh-voice-names': quote('풋홀드')})
        assert C.VoiceResult.model_validate(response.json()).command == 'forward'


def test_robot_wake_names_decide_the_prefix_strip(client, seeded, rt, monkeypatch):
    # Codex 21 차 P2: 서버가 더 긴 별명 「풋홀드 왼쪽으로」 를 알아도 로봇이 「풋홀드」 로 들었으면 그 이름만 뺀다 (왼쪽).
    from urllib.parse import quote
    monkeypatch.setenv('FH_VOICE_WAKE_NAMES', '풋홀드 왼쪽으로')
    with agent(client, seeded):
        rt.voice = Fake('헤이 풋홀드 왼쪽으로 돌아')
        response = client.post('/api/v1/agent/voice', content=b'RIFF0000WAVE',
                               headers={**bearer(seeded), 'content-type': 'audio/wav', 'x-fh-voice-followup': '0',
                                        'x-fh-voice-names': quote('풋홀드')})
        assert C.VoiceResult.model_validate(response.json()).command == 'turn_left'


def test_server_uses_the_robot_wake_threshold(client, seeded, rt):
    # Codex 22 차 P2: 로봇이 문턱 0.60 으로 받은 「헤이 폿폴트 앞으로 가」 는 서버도 같은 문턱으로 이름을 뺀다.
    from urllib.parse import quote
    with agent(client, seeded):
        rt.voice = Fake('헤이 폿폴트 앞으로 가')
        headers = {**bearer(seeded), 'content-type': 'audio/wav', 'x-fh-voice-followup': '0', 'x-fh-voice-names': quote('풋홀드')}
        response = client.post('/api/v1/agent/voice', content=b'RIFF0000WAVE', headers={**headers, 'x-fh-voice-threshold': '0.600'})
        assert C.VoiceResult.model_validate(response.json()).command == 'forward'


def test_follow_up_does_not_stop_on_a_stop_word_inside_the_name(client, seeded, rt):
    # Codex 23 차 P2: 깨운 뒤 「정지봇 앞으로 가」 는 로봇처럼 이름을 빼고 앞으로 (이름 안의 「정지」 로 서지 않음).
    from urllib.parse import quote
    with agent(client, seeded):
        rt.voice = Fake('정지봇 앞으로 가')
        response = client.post('/api/v1/agent/voice', content=b'RIFF0000WAVE',
                               headers={**bearer(seeded), 'content-type': 'audio/wav', 'x-fh-voice-followup': '1',
                                        'x-fh-voice-names': quote('정지봇')})
        assert C.VoiceResult.model_validate(response.json()).command == 'forward'


def test_stop_word_alias_keeps_stop_precedence(client, seeded, rt, monkeypatch):
    # Codex 24 차 P1: 별명 「정지」 + 「정지, 뒤로 가」 는 깨운 뒤든 한숨이든 정지 (로봇과 같은 판정).
    from urllib.parse import quote
    monkeypatch.setenv('FH_VOICE_WAKE_NAMES', '정지')
    with agent(client, seeded):
        for followup in ('1', '0'):
            rt.voice = Fake('정지, 뒤로 가')
            response = client.post('/api/v1/agent/voice', content=b'RIFF0000WAVE',
                                   headers={**bearer(seeded), 'content-type': 'audio/wav', 'x-fh-voice-followup': followup,
                                            'x-fh-voice-names': quote('정지')})
            assert C.VoiceResult.model_validate(response.json()).command == 'stop', followup


def test_overlapping_aliases_keep_stop_on_the_server(client, seeded, rt, monkeypatch):
    # Codex 28 차 P1: 긴 별명 「풋홀드 정지」 가 정지를 먹어 「뒤로」 가 되지 않게.
    from urllib.parse import quote
    monkeypatch.setenv('FH_VOICE_WAKE_NAMES', '풋홀드,풋홀드 정지')
    with agent(client, seeded):
        for followup in ('1', '0'):
            rt.voice = Fake('헤이 풋홀드 정지, 뒤로 가')
            response = client.post('/api/v1/agent/voice', content=b'RIFF0000WAVE',
                                   headers={**bearer(seeded), 'content-type': 'audio/wav', 'x-fh-voice-followup': followup,
                                            'x-fh-voice-names': quote('풋홀드,풋홀드 정지')})
            assert C.VoiceResult.model_validate(response.json()).command == 'stop', followup


def test_overlapping_aliases_keep_stop_on_the_app_path(client, seeded, rt, monkeypatch):
    # Codex 29 차 P1: /voice/wake 도 긴 별명 「풋홀드 정지」 가 정지를 먹지 않게.
    from .test_realtime import receive, screen
    monkeypatch.setenv('FH_VOICE_WAKE_NAMES', '풋홀드,풋홀드 정지')
    headers = app_token(client)
    rid = seeded['robots']['mine']
    with agent(client, seeded) as ag, screen(client, headers):
        rt.voice = Fake('헤이 풋홀드 정지, 뒤로 가')
        body = C.VoiceWake.model_validate(wake(client, rid, headers).json())
        assert body.woke and body.result.command == 'stop'
        receive(ag, 'stop')


def test_app_path_honors_a_standalone_stop_clause(client, seeded, rt, monkeypatch):
    # Codex 35 차 P1: 앱 길도 이름 없는 「정지. 뒤로 가」 는 정지.
    from .test_realtime import receive, screen
    monkeypatch.setenv('FH_VOICE_WAKE_NAMES', '풋홀드')
    headers = app_token(client)
    rid = seeded['robots']['mine']
    with agent(client, seeded) as ag, screen(client, headers):
        rt.voice = Fake('정지. 뒤로 가')
        body = C.VoiceWake.model_validate(wake(client, rid, headers).json())
        assert body.woke and body.result.command == 'stop'
        receive(ag, 'stop')

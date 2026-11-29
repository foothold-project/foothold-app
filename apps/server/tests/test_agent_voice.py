"""로봇 마이크 음성 (A24 · 11/29): POST /api/v1/agent/voice. 에이전트 토큰 관문 · A6 과 같은 낱말 · 서버는 로봇에 보내지 않음."""
from apps.contracts import models as C
from apps.server.fh_server import voice as V
from .test_realtime import agent, app_token, rt  # noqa: F401
from .test_voice import Fake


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

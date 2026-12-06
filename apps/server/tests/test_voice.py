"""음성 명령 (A6 · 11/29): POST /robots/{id}/voice. 낱말표 · 엔드포인트 관문 · 정지 길 · 실제 STT (녹음 파일)."""
import os
from pathlib import Path

import pytest

from apps.contracts import models as C
from apps.server.fh_server import voice as V
from .test_realtime import agent, app_token, receive, reply, rt, screen, send  # noqa: F401

FIXTURES = Path(os.environ.get('FH_VOICE_FIXTURES', '/home/jay/data/foothold-app-final/voice-a6/audio'))


@pytest.mark.parametrize('text, command', [
    ('전진', 'forward'), (' 앞으로 가', 'forward'), ('후진!', 'back'), ('뒤로', 'back'),
    ('왼쪽', 'left'), ('오른쪽으로', 'right'), ('왼쪽으로 돌아', 'turn_left'), ('오른쪽으로 돌아.', 'turn_right'),
    ('돌아', 'turn_around'), ('뒤로 돌아', 'turn_around'),
    ('멈춰', 'stop'), ('정지.', 'stop'), ('스톱', 'stop'), ('그만!', 'stop'), ('전진 말고 멈춰', 'stop'),
    ('재개', 'resume'), ('복귀', 'return'), ('돌아와', 'return'), ('앉아', 'sit'), ('일어나', 'stand'),
    ('안녕하세요', None), ('', None), ('전진 후진', None),
    ('전진하지 마', None), ('전진 하지 말고', None), ('앞으로 가지 마', None), ('복귀 안 돼', None), ('돌지 마', None),
    ('후진 금지', None), ('멈추지 마', 'stop'), ('전진하지 말고 멈춰', 'stop'),
    ('앞으로도 잘 부탁해', None), ('왼쪽에 뭐가 있어', None), ('돌아가신 분', None), ('계속 그러면 곤란해', None),
    ('전진해 주세요', 'forward'), ('복귀해', 'return'), ('앉아요.', 'sit'),
    ('앞으로 가세요', 'forward'), ('일어나세요', 'stand'), ('뒤로 가세요', 'back'), ('앉으세요', 'sit'),
    ('왼쪽으로 가세요', 'left'), ('계속 가세요', 'resume'), ('돌아오세요', 'return'),
    # 11/30 mai 11:58: 엎드려 는 sit 에서 떼어 lie_down · 상태 알려줘 는 status (몸 명령 없음)
    ('엎드려', 'lie_down'), ('엎드리세요', 'lie_down'), ('엎드려 주세요', 'lie_down'), ('앉아', 'sit'),
    ('상태 알려줘', 'status'), ('상태 알려 주세요', 'status'), ('상태', 'status'), ('상태 보고해', 'status'),
    ('상태 말해 줘', 'status'), ('상태가 이상해', None), ('엎드려서 기다려', None),
    # 18:59 OWNER-1859: 「Hey Foothold, QR 등록」 → 로봇이 QR 읽기 대기 (몸 명령 없음)
    ('QR 등록', 'pair_qr'), ('qr 등록해 줘', 'pair_qr'), ('큐알 등록', 'pair_qr'), ('큐알 등록해 주세요', 'pair_qr'),
    ('QR 등록 하지 마', None),
    ('기지개 켜', 'Stretch'), ('악수해 주세요', 'Hello'), ('하트', 'Heart'), ('인사해', 'Greet'),
    ('악수하지 마', None), ('인사하고 악수해', None), ('댄스해', None), ('점프해', None),
])
def test_words(text, command):
    assert V.parse(text) == command


def test_result_shapes():
    forward = V.result('전진', 'forward')
    assert forward.drive.axes == [0.5, 0.0, 0.0] and forward.run_op is None and forward.stop_delivered is None
    assert V.result('복귀', 'return').run_op == 'return'
    assert V.result('앉아', 'sit').posture is None   # 앉아 ≠ 엎드려 (LIST 06): 화면이 Sit 동작으로
    lie = V.result('엎드려', 'lie_down')
    assert (lie.posture, lie.drive, lie.run_op) == ('stand_down', None, None)
    status = V.result('상태 알려줘', 'status')  # 말로만 알림: 몸에 닿는 칸이 하나도 없다
    assert (status.command, status.drive, status.run_op, status.posture, status.stop_delivered) == ('status', None, None, None, None)
    assert {'lie_down', 'status', 'pair_qr'} <= set(C.VoiceCommand.__args__) and len(C.VoiceCommand.__args__) == 21   # 21: follow (12/06 「따라와」)
    pair = V.result('QR 등록', 'pair_qr')  # 로봇 안에서 대기만: 몸에 닿는 칸 없음
    assert (pair.command, pair.drive, pair.run_op, pair.posture) == ('pair_qr', None, None, None)
    assert 'QR 등록' in V.PROMPT
    assert '엎드려' in V.PROMPT and '상태' in V.PROMPT
    # 12/03: 「앞으로」 가 없어 서버만 「아트로」 로 적음. 낱말표의 이동 말이 안내 글에 다 있어야 (Jetson 줄에서 합침)
    assert all(w in V.PROMPT for w in ('앞으로', '앞으로 가', '뒤로 가', '돌아', '전진'))
    unknown = V.result('안녕하세요', None)
    assert (unknown.command, unknown.drive, unknown.run_op, unknown.posture) == (None, None, None, None)
    assert 'action' not in unknown.model_dump(mode='json')
    # Every drive is inside the simulation box the screen cmd path accepts.
    from apps.contracts.teleop import within_sim_ceiling
    assert all(within_sim_ceiling(axes) for axes, _ in V.DRIVES.values())
    # go_to (detect-2216) 는 낱말표가 아니라 parse_goto (탐지 이름표) 로 고른다
    assert set(V.DRIVES) | set(V.WORDS) | {'go_to'} == set(C.VoiceCommand.__args__)


class Fake:
    def __init__(self, text):
        self.text, self.calls = text, []

    async def __call__(self, audio):
        self.calls.append(audio)
        if isinstance(self.text, BaseException):
            raise self.text
        return self.text


def post(client, rid, headers, body=b'RIFF0000WAVE', kind='audio/wav'):
    return client.post(f'/api/v1/robots/{rid}/voice', headers={**headers, 'content-type': kind}, content=body)


def test_spoken_stop_takes_the_stop_path_without_a_lease(client, seeded, rt):
    headers = app_token(client)
    rid = seeded['robots']['mine']
    rt.voice = Fake('정지')
    with agent(client, seeded) as ag:
        response = post(client, rid, headers)
        assert response.status_code == 200, response.text
        body = C.VoiceResult.model_validate(response.json())
        assert (body.command, body.stop_delivered, body.transcript) == ('stop', True, '정지')
        receive(ag, 'stop')


def test_other_words_return_the_command_and_send_nothing(client, seeded, rt):
    headers = app_token(client)
    rid = seeded['robots']['mine']
    with agent(client, seeded) as ag, screen(client, headers) as ws:
        before = rt.arbiter.robot(str(rid)).stop_ref  # the connect STOP
        for text, command in (('전진', 'forward'), ('복귀', 'return'), ('안녕하세요', None)):
            rt.voice = Fake(text)
            body = post(client, rid, headers).json()
            assert body['command'] == command and body['transcript'] == text and body['stop_delivered'] is None
        # The agent saw no stop and no command: a ping round trip on the screen is the next thing.
        assert reply(ws, send(ws, 'ping'))['ok']
        assert rt.arbiter.robot(str(rid)).stop_ref == before


@pytest.mark.parametrize(('said', 'action'), [('기지개', 'Stretch'), ('악수', 'Hello'),
                                            ('하트', 'Heart'), ('인사', 'Greet')])
def test_app_mic_returns_button_action(client, seeded, rt, said, action):
    rt.voice = Fake(said)
    body = C.VoiceResult.model_validate(post(client, seeded['robots']['mine'], app_token(client)).json())
    assert (body.command, body.action) == (action, action)
    assert (body.drive, body.posture, body.run_op) == (None, None, None)


def test_gates(client, seeded, rt):
    headers = app_token(client)
    rid = seeded['robots']['mine']
    rt.voice = fake = Fake('정지')
    assert post(client, rid, {}).status_code == 401
    assert post(client, rid, headers, kind='text/plain').json()['error']['code'] == 'VOICE_AUDIO_INVALID'
    assert post(client, rid, headers, body=b'').json()['error']['code'] == 'VOICE_AUDIO_INVALID'
    too_big = post(client, rid, headers, body=b'x' * (V.MAX_BYTES + 1))
    assert (too_big.status_code, too_big.json()['error']['code']) == (413, 'VOICE_AUDIO_INVALID')
    assert fake.calls == []  # nothing reached the transcriber
    for error, code in ((V.Unavailable(), 'VOICE_UNAVAILABLE'), (BlockingIOError(), 'VOICE_BUSY'),
                        (ValueError(), 'VOICE_AUDIO_INVALID')):
        rt.voice = Fake(error)
        assert post(client, rid, headers).json()['error']['code'] == code
    assert rt.arbiter.robot(str(rid)).stop_ref == 0


def test_web_needs_csrf(client, seeded, rt):
    rid = seeded['robots']['mine']
    rt.voice = Fake('정지')
    login = client.post('/api/v1/auth/login', json={'username': 'one', 'password': 'fake-test-password', 'client': 'web'})
    assert post(client, rid, {}).status_code == 403
    assert post(client, rid, {'x-fh-csrf': login.json()['csrf_token']}).json()['command'] == 'stop'


def _transcriber():
    t = V.Transcriber()
    t._probe()  # the same check available() runs in its thread, here in line
    if not t.ready:
        pytest.skip('로컬 STT (faster_whisper · av · 모델 파일) 없음')
    try:
        t._load()
    except V.Unavailable as exc:
        pytest.skip(f'로컬 STT 없음: {exc}')
    return t


@pytest.mark.parametrize('name, command', [('forward', 'forward'), ('stop', 'stop'), ('return', 'return'),
                                           ('unknown', None)])
def test_real_stt_on_recordings(name, command):
    path = FIXTURES / f'{name}.wav'
    if not path.exists():
        pytest.skip(f'녹음 파일 없음: {path}')
    t = _transcriber()
    text = t._run(path.read_bytes())
    assert V.parse(text) == command, text


def test_real_stt_silence_gives_no_command():
    import io
    import wave
    t = _transcriber()
    buf = io.BytesIO()
    with wave.open(buf, 'wb') as f:
        f.setnchannels(1); f.setsampwidth(2); f.setframerate(16000); f.writeframes(b'\0\0' * 32000)
    assert V.parse(t._run(buf.getvalue())) is None


def test_real_stt_rejects_garbage():
    with pytest.raises(ValueError):
        _transcriber()._run(b'not audio at all')


def test_real_stt_mobile_upload_formats(client, seeded, rt):
    """(2) 모바일: 폰 앱 토큰 (Bearer) 으로 iOS Safari (audio/mp4 AAC) · Android Chrome (audio/webm opus) 녹음이
    같은 /voice 길을 탄다. 진짜 STT."""
    av = pytest.importorskip("av")  # requirements-voice.txt (보통 서버 시험 묶음에는 없음)
    import wave
    path = FIXTURES / 'forward.wav'
    if not path.exists():
        pytest.skip('녹음 파일 없음')
    t = _transcriber()
    rt.voice = t
    rid = seeded['robots']['mine']
    headers = app_token(client)
    with wave.open(str(path)) as w:
        rate, pcm = w.getframerate(), w.readframes(w.getnframes())
    import numpy as np
    samples = np.frombuffer(pcm, '<i2').reshape(1, -1)
    for fmt, codec, kind in (('mp4', 'aac', 'audio/mp4'), ('webm', 'libopus', 'audio/webm')):
        import io
        buf = io.BytesIO()
        with av.open(buf, 'w', format=fmt) as c:
            s = c.add_stream(codec, rate=48000)
            s.layout = 'mono'
            frame = av.AudioFrame.from_ndarray(samples, format='s16', layout='mono')
            frame.sample_rate = rate
            for f in av.AudioResampler(format='fltp' if codec == 'aac' else 's16', layout='mono', rate=48000).resample(frame):
                for p in s.encode(f):
                    c.mux(p)
            for p in s.encode(None):
                c.mux(p)
        body = post(client, rid, headers, body=buf.getvalue(), kind=kind).json()
        assert body['command'] == 'forward', (kind, body)


def test_long_clip_rejected_while_decoding():
    pytest.importorskip('av')
    import io, wave
    buf = io.BytesIO()
    with wave.open(buf, 'wb') as f:
        f.setnchannels(1); f.setsampwidth(1); f.setframerate(8000); f.writeframes(b'\x80' * 8000 * 30)  # 30 s, 240 KB
    with pytest.raises(ValueError, match='length'):
        V.Transcriber.decode(buf.getvalue())


def test_without_av_decode_is_unavailable(monkeypatch):
    import sys
    monkeypatch.setitem(sys.modules, 'av', None)  # import av -> ImportError
    with pytest.raises(V.Unavailable):
        V.Transcriber.decode(b'x')


def test_slot_held_until_work_ends():
    import asyncio, threading
    gate = threading.Event()
    t = V.Transcriber(waiting=0)
    t._run = lambda audio: gate.wait(5) and 'ok'
    async def scenario():
        first = asyncio.create_task(t(b'a'))
        await asyncio.sleep(.05)
        first.cancel()
        await asyncio.sleep(.05)
        with pytest.raises(BlockingIOError):  # the cancelled caller's work still runs
            await t(b'b')
        gate.set()
        await asyncio.sleep(.2)
        assert t.busy == 0
    asyncio.run(scenario())


def test_missing_tokenizer_is_unavailable(tmp_path):
    (tmp_path / 'model.bin').write_bytes(b'x')
    with pytest.raises(V.Unavailable):
        V.Transcriber(model_dir=str(tmp_path))._load()


def _settle(t):
    import time
    deadline = time.monotonic() + 60
    while t.probing and time.monotonic() < deadline:
        time.sleep(.05)


def test_session_reports_voice_feature(client, seeded, rt, tmp_path):
    """GET /auth/session features.voice: STT 가 있으면 true, 모델이 없으면 false (웹은 말하기 단추를 숨긴다)."""
    headers = app_token(client)
    rt.voice = t = V.Transcriber(model_dir=str(tmp_path))  # no model files here
    assert client.get('/api/v1/auth/session', headers=headers).json()['features'] == {'voice': False, 'measure_vy': True}
    _settle(t)
    assert client.get('/api/v1/auth/session', headers=headers).json()['features'] == {'voice': False, 'measure_vy': True}
    # Codex daee1e88 P2: files present but not a model (empty or broken) is not voice either.
    (tmp_path / 'model.bin').write_bytes(b''); (tmp_path / 'tokenizer.json').write_text('')
    rt.voice = t = V.Transcriber(model_dir=str(tmp_path))
    client.get('/api/v1/auth/session', headers=headers)
    _settle(t)
    assert client.get('/api/v1/auth/session', headers=headers).json()['features'] == {'voice': False, 'measure_vy': True}
    real = V.Transcriber()
    real._probe()
    if not real.ready:
        pytest.skip('로컬 STT 없음')
    rt.voice = V.Transcriber()
    # Codex ea0233dd P2: the first session call does not wait for the cold load; it answers false at once
    # and the load runs in its own thread. The next call after it finishes says true.
    import time
    t0 = time.monotonic()
    assert client.get('/api/v1/auth/session', headers=headers).json()['features'] == {'voice': False, 'measure_vy': True}
    assert time.monotonic() - t0 < 1.0
    _settle(rt.voice)
    assert client.get('/api/v1/auth/session', headers=headers).json()['features'] == {'voice': True, 'measure_vy': True}
    C.SessionInfo.model_validate(client.get('/api/v1/auth/session', headers=headers).json())


def test_session_survives_any_stt_failure(client, seeded, rt, monkeypatch):
    """Codex ea0233dd P2: an optional STT failure that is not ImportError (an OSError from a native library)
    never fails session recovery."""
    headers = app_token(client)
    rt.voice = t = V.Transcriber()
    def broken():
        raise OSError('libavcodec.so: cannot open shared object file')
    monkeypatch.setattr(t, '_load_once', broken)
    assert client.get('/api/v1/auth/session', headers=headers).status_code == 200
    _settle(t)
    response = client.get('/api/v1/auth/session', headers=headers)
    assert response.status_code == 200 and response.json()['features'] == {'voice': False, 'measure_vy': True}


def test_readiness_recovers_without_restart(monkeypatch):
    """Codex ea0233dd P2: a failed probe is tried again after RETRY_S, and a /voice worker load that succeeds
    sets ready at once."""
    t = V.Transcriber()
    calls = []
    def flaky():
        calls.append(1)
        if len(calls) == 1:
            raise V.Unavailable('model missing')
        return object()
    monkeypatch.setattr(t, '_load_once', flaky)
    monkeypatch.setitem(__import__('sys').modules, 'av', __import__('types').ModuleType('av'))
    assert t.available() is False
    _settle(t)
    assert t.ready is False and t.available() is False and len(calls) == 1  # not again before RETRY_S
    t.probed_at -= t.RETRY_S
    t.available()
    _settle(t)
    assert t.available() is True and len(calls) == 2
    # The worker path: a fresh transcriber whose first real use loads fine is ready for sessions too.
    w = V.Transcriber()
    monkeypatch.setattr(w, '_load_once', lambda: object())
    w.ready = False
    w._load()
    assert w.available() is True

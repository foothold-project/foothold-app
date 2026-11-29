"""A24 로봇 이름 부르기: 깨우기 말 판정 · 말 끊기 · 조종권 규칙 (폰과 같은 Hub 문) · 녹음 파일 흐름.

녹음 파일은 로컬 TTS (facebook/mms-tts-kor) 로 만든 /home/jay/data/foothold-app-final/voice-a24/audio/*.wav.
실제 받아쓰기 (faster-whisper) 시험은 모델 · 파일이 없으면 건너뛴다.
"""
import asyncio
import os
from pathlib import Path
import threading

import pytest

from test_phone import Harness
from foothold_agent.safety.core import Z
from foothold_agent.voice import sound
from foothold_agent.voice.actor import Actor
from foothold_agent.voice.relay import RelayError, origin_from_ws
from foothold_agent.voice.runner import Runner
from foothold_agent.voice.wake import Flow, Segmenter, match

AUDIO = Path(os.environ.get('FH_VOICE_A24_AUDIO', '/home/jay/data/foothold-app-final/voice-a24/audio'))
MODEL = os.environ.get('FH_VOICE_WAKE_MODEL', '/home/jay/data/models/faster-whisper-small')
NAMES = ['풋홀드']


@pytest.mark.parametrize('text, hit', [
    ('헤이 풋홀드', ''), ('헤이, 풋홀드!', ''), ('Hey 풋홀드', ''), ('에이 풋홀드', ''), ('헤이 폿홀드', ''),
    ('헤이 풋홀드 앞으로', '앞으로'), ('풋홀드', ''),
    ('비이 풋홀드 앞으로', '앞으로'), ('헤이 구글', None), ('헤이 시리', None), ('헤이 부탁해', None), ('안녕하세요', None), ('앞으로 가', None), ('', None), ('헤이', None),
    ('풋볼', None),
])
def test_wake_match(text, hit):
    got = match(text, NAMES)
    assert (got[1] if got else None) == hit, got


def test_similar_sounding_name_also_wakes():
    # 알려진 한계: 이름과 비슷한 소리 (풋볼) 도 깨운다. 깨움은 대답 소리 · 6 초 듣기뿐, 명령은 따로 맞아야 움직인다.
    assert match('헤이 풋볼', NAMES) is not None


def test_english_alias():
    assert match('hey foothold', ['풋홀드', 'foothold'])[1] == ''
    assert match('hey football', ['풋홀드', 'foothold']) is None


def tone(sec, db=-20.0):
    import math
    amp = 32768 * 10 ** (db / 20)
    from array import array
    return array('h', (int(amp * math.sin(2 * math.pi * 440 * i / 16000)) for i in range(int(16000 * sec)))).tobytes()


def quiet(sec):
    return b'\0\0' * int(16000 * sec)


def test_segmenter_splits_on_pauses_and_drops_clicks():
    s = Segmenter()
    pcm = quiet(1) + tone(0.8) + quiet(0.6) + tone(0.6) + quiet(1) + tone(0.05) + quiet(1)
    out = []
    for i in range(0, len(pcm), 3200):
        out += s.feed(pcm[i:i + 3200])
    assert len(out) == 2  # 0.05 s 딸깍은 말이 아님
    assert 0.7 < len(out[0]) / 32000 < 1.2 and 0.5 < len(out[1]) / 32000 < 1.0


def test_segmenter_caps_long_speech():
    s = Segmenter(max_s=2.0)
    out = s.feed(quiet(0.5) + tone(5))
    assert len(out) == 2 and all(len(u) / 32000 <= 2.01 for u in out)


class Clock:
    t = 0.0

    def __call__(self):
        return self.t


def test_flow_wake_then_one_command_then_back_to_sleep():
    clock = Clock()
    heard = iter(['헤이 풋홀드', '앞으로 가는 말 (서버가 받아씀)', '앞으로 가'])
    flow = Flow(lambda pcm: next(heard), NAMES, now=clock)
    assert flow.step(b'a') == ('wake', None)
    assert flow.step(b'b') == ('command', b'b')  # 깨운 뒤 한 마디는 로컬로 판정하지 않고 그대로 서버로
    assert flow.step(b'c') == ('ignore', None)   # 다시 잠: 깨우기 말 없는 명령은 버림


def test_flow_one_breath_and_timeout():
    clock = Clock()
    flow = Flow(lambda pcm: {b'1': '헤이 풋홀드 멈춰', b'2': '헤이 풋홀드'}.get(pcm, '음'), NAMES, now=clock, listen_s=5)
    assert flow.step(b'1') == ('command', b'1')
    assert flow.step(b'2') == ('wake', None)
    clock.t = 6
    assert flow.expired()
    assert flow.step(b'3') == ('ignore', None)


def test_origin_from_ws():
    assert origin_from_ws('wss://fh.example.com:8443/api/v1/agent/ws') == 'https://fh.example.com:8443'
    assert origin_from_ws('ws://127.0.0.1:8871/api/v1/agent/ws') == 'http://127.0.0.1:8871'
    with pytest.raises(ValueError):
        origin_from_ws('ws://10.0.0.5/api/v1/agent/ws')


# ---------------------------------------------------------------- 조종권 규칙 (Hub)

@pytest.fixture
def h():
    fixture = Harness()
    fixture.state(True)  # 시뮬이 시작 STOP 을 확인하면 시작 잠김은 사람 없이 풀린다 (owner 11/28 20:45)
    fixture.hub.tick()
    fixture.state(False)
    fixture.hub.tick()
    yield fixture
    fixture.hub.close()
    fixture.verifier.close()


def run(h, coroutine):
    return asyncio.run(coroutine)


def actor(h):
    async def sleep(s):
        h.clock.t = round(h.clock.t + s, 6)
        h.state(False)
        h.hub.tick()
    return Actor(h.hub, sleep=sleep)


def moved(h, start=0):
    return [o.velocity for o in h.outputs[start:] if getattr(o, 'velocity', None) not in (None, Z, (0, 0, 0))]


def voice_events(h):
    return [e['data'] for e in h.events if e.get('code') == 'VOICE_COMMAND']


FORWARD = {'transcript': '앞으로 가', 'command': 'forward', 'drive': {'axes': [0.5, 0.0, 0.0], 'duration_s': 2.0}}


def test_free_robot_drives_then_hands_back(h):
    a = actor(h)
    assert not h.hub.session.core.latch
    assert run(h, a.execute(FORWARD)) == 'done'
    moved = [o.velocity for o in h.outputs if getattr(o, 'velocity', None) not in (None, Z, (0, 0, 0))]
    assert moved and all(v[0] > 0 and v[1] == 0 and v[2] == 0 for v in moved)
    assert h.outputs[-1].velocity in (Z, (0, 0, 0))
    assert h.hub.owner is None and not h.hub.session.core.latch  # 넘김: 잠김 없이 서 있음
    assert a.device not in [p.device for p in h.hub.peers.values()]
    assert voice_events(h)[-1] == {'transcript': '앞으로 가', 'command': 'forward', 'outcome': 'done', 'source': 'robot_mic',
                                   'reason': '「앞으로 가」 → 전진 했습니다'}
    taken = [e for e in h.events if e.get('code') == 'PHONE_LEASE_TAKEN']
    assert taken and taken[-1]['data']['user_id'] == 'robot-voice'


def test_someone_else_holds_control_voice_only_answers(h):
    peer, _ = h.moving()
    h.cmd(peer, 0)
    before = len(h.outputs)
    a = actor(h)
    assert run(h, a.execute(FORWARD)) == 'held'
    assert h.hub.owner is peer and not moved(h, before)
    assert voice_events(h)[-1]['outcome'] == 'held'
    assert h.cmd(peer)['applied'] != list(Z)  # 그 사람은 계속 조종한다


def test_spoken_stop_always_works_even_when_someone_else_drives(h):
    peer, _ = h.moving()
    a = actor(h)
    assert run(h, a.execute({'transcript': '멈춰', 'command': 'stop'})) == 'stopped'
    assert h.hub.session.core.latch and h.outputs[-1].velocity in (Z, (0, 0, 0))
    assert h.cmd(peer)['applied'] == list(Z)  # 잠김: 다시 움직이려면 앱에서 정지 풀기
    assert voice_events(h)[-1]['outcome'] == 'stopped'


def test_latched_robot_does_not_move_by_voice(h):
    h.hub.stop(cause='user_stop')
    before = len(h.outputs)
    assert run(h, actor(h).execute(FORWARD)) == 'latched'
    assert not moved(h, before) and h.hub.owner is None


def test_stop_during_a_voice_drive_cuts_it(h):
    a = actor(h)

    async def sleep(s):
        h.clock.t = round(h.clock.t + s, 6)
        h.state(False)
        h.hub.tick()
        if h.clock.t > 0.5 and not h.hub.session.core.latch:
            h.hub.stop(cause='user_stop')  # 앱의 정지 단추가 들어옴
    a.sleep = sleep
    assert run(h, a.execute(FORWARD)) == 'interrupted'
    assert h.hub.session.core.latch and h.hub.owner is None
    assert h.outputs[-1].velocity in (Z, (0, 0, 0))


def test_unknown_and_app_only_commands_do_nothing(h):
    a = actor(h)
    before = len(h.outputs)
    assert run(h, a.execute({'transcript': '안녕하세요', 'command': None})) == 'unknown'
    assert run(h, a.execute({'transcript': '복귀', 'command': 'return', 'run_op': 'return'})) == 'unsupported'
    assert run(h, a.execute({'transcript': '앉아', 'command': 'sit', 'posture': 'stand_down'})) == 'unsupported'
    assert not moved(h, before) and [e['outcome'] for e in voice_events(h)] == ['unknown', 'unsupported', 'unsupported']


# ---------------------------------------------------------------- 녹음 파일 → 흐름 전체 (가짜 서버)

class LoopThread:
    def __enter__(self):
        self.loop = asyncio.new_event_loop()
        self.thread = threading.Thread(target=self.loop.run_forever, daemon=True)
        self.thread.start()
        return self.loop

    def __exit__(self, *exc):
        self.loop.call_soon_threadsafe(self.loop.stop)
        self.thread.join(2)


def fake_relay(results):
    sent = []

    def relay(wav):
        sent.append(wav)
        item = results.pop(0)
        if isinstance(item, Exception):
            raise item
        return item
    relay.sent = sent
    return relay


def scripted_local(texts):
    it = iter(texts)
    return lambda pcm: next(it, '음')


def make_runner(h, local, relay, files=None, pcm=None):
    io = sound.Recorded(files or [])
    clock = Clock()
    if pcm is not None:
        def chunks():  # 녹음 시간만큼 시계가 간다
            for i in range(0, len(pcm), 3200):
                clock.t += 0.1
                yield pcm[i:i + 3200]
        io.chunks = chunks
    flow = Flow(local, NAMES, now=clock)
    a = actor(h)
    return io, clock, flow, a


def drive_runner(h, local, relay, pcm):
    io, clock, flow, a = make_runner(h, local, relay, pcm=pcm)
    with LoopThread() as loop:
        r = Runner(io, flow, relay, a, loop, now=clock)
        r.run()
    return r, io


def test_runner_wake_command_and_event(h):
    pcm = quiet(1) + tone(0.7) + quiet(0.8) + tone(0.6) + quiet(1)
    relay = fake_relay([FORWARD])
    r, io = drive_runner(h, scripted_local(['헤이 풋홀드']), relay, pcm)
    assert [k for k, _ in r.log] == ['wake', 'command'] and r.log[-1][1] == 'done'
    assert len(relay.sent) == 1 and relay.sent[0][:4] == b'RIFF'  # 깨운 뒤 한 마디만 밖으로
    assert len(io.played) == 2  # 깨움 대답 · 한 일 대답
    assert voice_events(h)[-1]['outcome'] == 'done'


def test_runner_without_wake_word_sends_nothing(h):
    pcm = quiet(1) + tone(0.7) + quiet(1) + tone(0.6) + quiet(1)
    relay = fake_relay([])
    r, io = drive_runner(h, scripted_local(['앞으로 가', '멈춰']), relay, pcm)
    assert r.log == [] and relay.sent == [] and io.played == [] and voice_events(h) == []


def test_runner_server_down_still_stops_but_never_moves(h):
    pcm = quiet(1) + tone(0.7) + quiet(0.8) + tone(0.6) + quiet(1) + tone(0.7) + quiet(0.8) + tone(0.6) + quiet(1)
    relay = fake_relay([RelayError('SERVER_UNREACHABLE'), RelayError('SERVER_UNREACHABLE')])
    local = scripted_local(['헤이 풋홀드', '앞으로 가', '헤이 풋홀드', '멈춰'])
    r, _ = drive_runner(h, local, relay, pcm)
    assert [o for k, o in r.log if k == 'command'] == ['server_error', 'stopped']
    # 서버에 못 닿은 말도 사건으로 남는다 (A25 에서 찾음: code= 가 _audit 의 code 와 겹쳐 사건이 사라졌음)
    assert [(e['outcome'], e.get('error_code')) for e in voice_events(h)] == [('server_error', 'SERVER_UNREACHABLE'), ('stopped', None)]
    assert h.hub.session.core.latch
    assert not [o for o in h.outputs if getattr(o, 'velocity', None) not in (None, Z, (0, 0, 0))]


# ---------------------------------------------------------------- 실제 받아쓰기 · 녹음 파일

def _local():
    if not os.path.isfile(os.path.join(MODEL, 'model.bin')):
        pytest.skip('로컬 받아쓰기 모델 없음')
    pytest.importorskip('faster_whisper')
    from foothold_agent.voice.runner import Local
    return Local(MODEL, NAMES, threads=4)


@pytest.fixture(scope='module')
def local():
    return _local()


@pytest.mark.parametrize('name, kinds', [
    ('wake_forward', ['wake', 'command']), ('wake_stop', ['wake', 'command']),
    ('wake_oneshot_forward', ['command']), ('wake', ['wake']),
    ('no_wake_forward', []), ('no_wake_chat', []), ('other_name', []),
])
def test_recordings_with_real_wake_model(name, kinds, local):
    path = AUDIO / f'{name}.wav'
    if not path.exists():
        pytest.skip(f'녹음 파일 없음: {path}')
    clock = Clock()
    flow = Flow(local, NAMES, now=clock)
    seg = Segmenter()
    got = []
    for chunk in sound.file_chunks(str(path)):
        for utterance in seg.feed(chunk):
            kind, _ = flow.step(utterance)
            if kind != 'ignore':
                got.append(kind)
    assert got == kinds, (name, flow.last)

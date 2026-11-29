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


def test_similar_sounding_name_no_longer_wakes():
    # A24 의 알려진 한계 (풋볼도 깸) 는 「헤이」 한 덩어리 비교 때문이었음. 이름 쪽 자모를 따로 세면서 (Codex P1) 없어짐.
    assert match('헤이 풋볼', NAMES) is None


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
    flow = Flow(lambda pcm: {b'1': '헤이 풋홀드 앞으로 가', b'2': '헤이 풋홀드', b'4': '헤이 풋홀드 멈춰'}.get(pcm, '음'),
                NAMES, now=clock, listen_s=5)
    assert flow.step(b'1') == ('command', b'1')
    assert flow.step(b'4') == ('stop', b'4')  # 이름 붙인 정지도 서버 없이 (Codex 5 차 P2)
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


THREADED = {'test_slow_speaker_does_not_block_the_mic_thread', 'test_echo_window_starts_after_the_reply_is_played',
            'test_wake_window_opens_after_the_wake_reply'}


@pytest.fixture(autouse=True)
def inline_replies(monkeypatch, request):
    # 시험의 가짜 시계는 실제 시간보다 빨리 가므로, 대답 스레드를 기다리지 않게 그 자리에서 낸다 (threaded 표시 시험만 스레드).
    if request.node.name not in THREADED:
        monkeypatch.setattr(Runner, 'threaded_replies', False)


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
    r, io = drive_runner(h, scripted_local(['앞으로 가', '안녕하세요']), relay, pcm)
    assert r.log == [] and relay.sent == [] and io.played == [] and voice_events(h) == []


def test_runner_server_down_still_stops_but_never_moves(h):
    pcm = quiet(1) + tone(0.7) + quiet(0.8) + tone(0.6) + quiet(1) + tone(0.7) + quiet(0.8) + tone(0.6) + quiet(1)
    relay = fake_relay([RelayError('SERVER_UNREACHABLE'), RelayError('SERVER_UNREACHABLE')])
    local = scripted_local(['헤이 풋홀드', '앞으로 가', '헤이 풋홀드', '멈춰'])
    io, clock, flow, a = make_runner(h, local, relay, pcm=pcm)
    real_chunks, box = io.chunks, {}

    def chunks():  # 가짜 시계: 앞 명령 스레드가 끝나야 시계가 간다 (늦은 대답 소리가 다음 깨움 말을 덮지 않게)
        for chunk in real_chunks():
            if box['r'].worker is not None:
                box['r'].worker.join(5)
            yield chunk
    io.chunks = chunks
    with LoopThread() as loop:
        r = box['r'] = Runner(io, flow, relay, a, loop, now=clock)
        r.run()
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
    ('wake_forward', ['wake', 'command']), ('wake_stop', ['wake', 'stop']), ('wake_jeongji', ['wake', 'stop']),
    ('wake_jeonjin', ['wake', 'command']), ('wake_unknown', ['wake', 'command']),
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


# ---------------------------------------------------------------- Codex P1 (11/29 20:19)

@pytest.mark.parametrize('text, names', [('헤이', ['X']), ('헤이 앞으로 가', ['X']), ('헤이요 멈춰', ['X']),
                                         ('하이 전진', ['X']), ('헤이', ['봇']), ('헤이 후진', ['엑스'])])
def test_greeting_alone_is_not_the_name(text, names):
    # (a) 짧은 이름이면 「헤이」 까지 한 덩어리 비교가 인사말만으로 지나갔음
    assert match(text, names) is None


def test_short_names_still_wake():
    assert match('헤이 X', ['X']) is not None and match('헤이 엑스 앞으로', ['엑스'])[1] == '앞으로'
    assert match('비이 풋홀드 앞으로', NAMES)[1] == '앞으로'


def test_flow_stop_words_need_no_name():
    # (a) 정함: 정지 말은 이름 없이도 (정지 우선). 다른 명령은 이름이 있어야 한다.
    clock = Clock()
    flow = Flow({b'1': '멈춰', b'2': '앞으로 가', b'3': '정지!', b'4': '복귀해'}.get, NAMES, now=clock)
    assert flow.step(b'1') == ('stop', b'1')
    assert flow.step(b'2') == ('ignore', None)
    assert flow.step(b'3') == ('stop', b'3')
    assert flow.step(b'4') == ('ignore', None)


def test_runner_stop_without_name_latches_without_server(h):
    pcm = quiet(1) + tone(0.6) + quiet(1)
    relay = fake_relay([])
    r, _ = drive_runner(h, scripted_local(['멈춰']), relay, pcm)
    assert relay.sent == [] and [o for k, o in r.log if k == 'command'] == ['stopped']
    assert h.hub.session.core.latch and voice_events(h)[-1]['command'] == 'stop'


@pytest.mark.parametrize('between', ['stop_unlock', 'take_release'])
def test_control_changed_while_transcribing_drops_the_command(h, between):
    # (b) 받아쓰는 동안 STOP · 풀기 · 반납 (또는 남이 쥐었다 놓음) 이 끼면, 끝난 뒤 빈 조종권으로 그 전 말대로 움직이지 않는다.
    pcm = quiet(1) + tone(0.7) + quiet(0.8) + tone(0.6) + quiet(1)
    results = [FORWARD]
    sent = []
    holder = {}

    def relay(wav):
        sent.append(wav)

        def interleave():
            peer = holder['peer']
            assert h.take(peer)['ok']
            if between == 'stop_unlock':
                h.hub.stop(cause='user_stop')
                h.unlock(peer)
            assert h.send(peer, 'lease.release')['ok']
            holder['free'] = h.hub.owner is None and not h.hub.session.core.latch
        done = threading.Event()

        def call():
            try:
                interleave()
            except BaseException as error:
                holder['error'] = repr(error)
            finally:
                done.set()
        holder['loop'].call_soon_threadsafe(call)
        done.wait(5)
        return results.pop(0)
    holder['peer'] = h.connect()[0]  # 앱 (폰) 하나가 붙어 있음
    io, clock, flow, a = make_runner(h, scripted_local(['헤이 풋홀드']), relay, pcm=pcm)
    before = len(h.outputs)
    with LoopThread() as loop:
        holder['loop'] = loop
        r = Runner(io, flow, relay, a, loop, now=clock)
        r.run()
    assert 'error' not in holder, holder.get('error')
    assert holder['free']  # 끝났을 때는 빈 조종권 · 잠김 없음: 옛 코드는 여기서 움직였음
    assert [o for k, o in r.log if k == 'command'] == ['stale']
    assert not moved(h, before)
    event = voice_events(h)[-1]
    assert event['outcome'] == 'stale' and '바뀌어' in event['reason']


def test_stop_is_never_dropped_as_stale(h):
    a = actor(h)
    mark = a.mark()
    h.hub.stop(cause='user_stop')
    assert run(h, a.execute({'transcript': '멈춰', 'command': 'stop'}, mark=mark)) == 'stopped'


# ---------------------------------------------------------------- Codex 재검토 P1 (20:54)

@pytest.mark.parametrize('text, stop', [('멈춰', True), ('정지!', True), ('멈춰 멈춰', True), ('그만해요', True), ('스톱', True),
                                        ('그만큼 좋아요', False), ('정지선 앞에서', False), ('멈추는 게 좋겠다', False), ('', False)])
def test_stop_phrase_is_the_whole_utterance(text, stop):
    from foothold_agent.voice.wake import stop_phrase
    assert stop_phrase(text) is stop


def test_ordinary_speech_with_stop_syllables_does_not_stop():
    flow = Flow({b'1': '그만큼 좋아요'}.get, NAMES, now=Clock())
    assert flow.step(b'1') == ('ignore', None)


def test_bare_stop_inside_wake_window_is_local():
    clock = Clock()
    flow = Flow({b'1': '헤이 풋홀드', b'2': '멈춰'}.get, NAMES, now=clock)
    assert flow.step(b'1') == ('wake', None)
    assert flow.step(b'2') == ('stop', b'2')  # 서버를 기다리지 않음


def test_missing_snapshot_fails_closed_for_motion(h):
    before = len(h.outputs)
    assert run(h, actor(h).execute(FORWARD, mark=('unavailable',))) == 'stale'
    assert not moved(h, before)
    assert run(h, actor(h).execute({'transcript': '멈춰', 'command': 'stop'}, mark=('unavailable',))) == 'stopped'


@pytest.mark.parametrize('name', ['wake_stop', 'wake_jeongji'])
def test_recorded_stop_latches_with_server_down(h, local, name):
    # Codex 재검토 P1: 실제 녹음의 정지 말이 서버 없이 로봇 안에서 잠김까지 가야 한다.
    path = AUDIO / f'{name}.wav'
    if not path.exists():
        pytest.skip(f'녹음 파일 없음: {path}')
    relay = fake_relay([RelayError('SERVER_UNREACHABLE')] * 3)
    r, _ = drive_runner(h, local, relay, sound.read_wav(str(path)) + quiet(1))
    assert relay.sent == [] and h.hub.session.core.latch, r.log


@pytest.mark.parametrize('alias', ['정지', '스톱'])
def test_stop_phrase_wins_over_a_colliding_name(alias):
    flow = Flow({b'1': alias}.get, [alias], now=Clock())
    assert flow.step(b'1') == ('stop', b'1')


@pytest.mark.parametrize('text', ['정지해 주세요', '멈춰 주세요', '그만해 주세요', '멈춰주세요', '스톱해 주세요'])
def test_polite_stop_without_name(text):
    from foothold_agent.voice.wake import stop_phrase
    assert stop_phrase(text)


@pytest.mark.parametrize('stop_said', ['멈춰', '헤이 풋홀드 멈춰', '헤이 풋홀드, 정지해 주세요'])
def test_spoken_stop_cuts_a_voice_drive_in_progress(h, stop_said):
    # Codex 3 차 P1: 앞 명령이 움직이는 동안에도 마이크가 정지 말을 듣고 바로 잠근다 (SF-02).
    # Codex 4 차 P1: 이름을 붙인 정지 (헤이 풋홀드 멈춰) 도 같은 길로.
    pcm = quiet(1) + tone(0.7) + quiet(0.8) + tone(0.6) + quiet(0.8) + tone(0.6) + quiet(1)
    relay = fake_relay([FORWARD])
    io, clock, flow, a = make_runner(h, scripted_local(['헤이 풋홀드', '앞으로 가', stop_said]), relay, pcm=pcm)
    started = threading.Event()

    async def slow_sleep(sec):  # 실제 시간으로 움직이는 2 s (마이크가 그동안 다음 말을 듣는다)
        started.set()
        await asyncio.sleep(0.05)
        h.clock.t = round(h.clock.t + sec, 6)
        h.state(False)
        h.hub.tick()
    a.sleep = slow_sleep
    real_chunks = io.chunks

    def chunks():
        for i, chunk in enumerate(real_chunks()):
            if i == 38:  # 명령 말 (25~31) 이 끝나 넘겨진 뒤 움직임이 시작될 때까지 기다렸다가 정지 말 (39~)
                started.wait(30)
            yield chunk
    io.chunks = chunks
    with LoopThread() as loop:
        r = Runner(io, flow, relay, a, loop, now=clock)
        r.run()
    outcomes = [o for k, o in r.log if k == 'command']
    assert 'stopped' in outcomes and 'interrupted' in outcomes, r.log
    assert h.hub.session.core.latch and h.outputs[-1].velocity in (Z, (0, 0, 0))


def test_relay_fallback_uses_its_own_transcript_not_a_later_stop(h):
    # Codex 4 차 P2: 서버를 기다리는 동안 들은 정지 말이 flow.last 를 덮어도, 실패한 앞 명령은 자기 글로 처리한다.
    pcm = quiet(1) + tone(0.7) + quiet(0.8) + tone(0.6) + quiet(0.8) + tone(0.6) + quiet(1)
    stopped = threading.Event()

    def relay(wav):
        stopped.wait(5)  # 정지 말이 먼저 처리된 뒤에 서버 실패
        raise RelayError('SERVER_UNREACHABLE')
    io, clock, flow, a = make_runner(h, scripted_local(['헤이 풋홀드', '앞으로 가', '멈춰']), relay, pcm=pcm)
    real_execute = a.execute

    def execute(result, **kw):
        coro = real_execute(result, **kw)
        if result.get('command') == 'stop':
            async def wrap():
                try:
                    return await coro
                finally:
                    stopped.set()
            return wrap()
        return coro
    a.execute = execute
    with LoopThread() as loop:
        r = Runner(io, flow, relay, a, loop, now=clock)
        r.run()
    outcomes = [o for k, o in r.log if k == 'command']  # 두 스레드라 기록 순서는 정해지지 않음
    assert sorted(outcomes) == ['server_error', 'stopped'], r.log  # 예전: 정지가 두 번 (실패한 명령이 뒤 정지 글을 씀)
    assert [(e['outcome'], e.get('error_code')) for e in voice_events(h)] == [('stopped', None), ('server_error', 'SERVER_UNREACHABLE')]


@pytest.mark.parametrize('said,want', [('헤이 풋홀드 앞으로 가', []), ('멈춰', ['stopped'])])
def test_control_change_mid_utterance_is_stop_only(h, said, want):
    # Codex 5 차 P1: 말 도중 정지 · 풀기 · 반납이 끼면 그 말로는 움직이지 않는다.
    # Codex 6 차 P1: 그래도 그 말이 정지면 정지는 그대로 (조종권이 넘어가는 순간의 「멈춰」 를 버리지 않음).
    relay = fake_relay([FORWARD])
    io, clock, flow, a = make_runner(h, scripted_local([said]), relay)
    gen = [0]
    a.mark = lambda: ('gen', gen[0])
    with LoopThread() as loop:
        r = Runner(io, flow, relay, a, loop, now=clock)
        pcm = tone(0.7) + quiet(1)
        for i in range(0, len(pcm), 3200):
            if i == 3200 * 3:
                gen[0] += 1  # 말 도중 남이 쥠 · 풀기
            clock.t += 0.1
            r.feed(pcm[i:i + 3200])
    assert relay.sent == [] and [o for k, o in r.log if k == 'command'] == want, r.log


def test_audio_gap_drops_the_pending_utterance_and_wake_window(h):
    # Codex 6 차 P2: 본체 마이크가 끊겼다 이어지면 (Go2Dds 가 b'' 를 줌) 끊기 앞의 말 · 깨운 창을 잇지 않는다.
    relay = fake_relay([FORWARD])
    io, clock, flow, a = make_runner(h, scripted_local(['헤이 풋홀드', '앞으로 가']), relay)
    with LoopThread() as loop:
        r = Runner(io, flow, relay, a, loop, now=clock)
        for part in (quiet(0.5), tone(0.7), quiet(1.0), tone(0.4)):
            for i in range(0, len(part), 3200):
                clock.t += 0.1
                r.feed(part[i:i + 3200])
        r.feed(b'')  # 끊김
        for i in range(0, len(quiet(1.0)), 3200):
            clock.t += 0.1
            r.feed(quiet(1.0)[i:i + 3200])
    assert [k for k, _ in r.log] == ['wake'] and relay.sent == [] and flow.until is None


def test_named_stop_inside_the_wake_window_is_local():
    flow = Flow({b'1': '헤이 풋홀드', b'2': '헤이 풋홀드 멈춰'}.get, NAMES, now=Clock())
    assert flow.step(b'1') == ('wake', None)
    assert flow.step(b'2') == ('stop', b'2')  # Codex 6 차 P2


def test_worker_reply_keeps_the_mic_segment(h):
    # Codex 5 차 P1: 명령 스레드의 대답이 마이크 스레드가 듣던 말 (정지일 수 있음) 을 지우지 않는다.
    relay = fake_relay([])
    io, clock, flow, a = make_runner(h, scripted_local([]), relay)
    with LoopThread() as loop:
        r = Runner(io, flow, relay, a, loop, now=clock)
        r.segmenter.feed(tone(0.3))
        assert r.segmenter.speaking
        r.say('done', worker=True)
        assert r.segmenter.speaking and r.mute_until == 0.0 and r.busy_until > clock.t
        r.say('wake')  # 마이크 스레드 자기 대답도 듣던 말을 지우지 않음. 메아리 창 동안은 정지만 (Codex 8 차 P2)
        assert r.segmenter.speaking and (r.replying() or r.echo_until > clock.t)


def test_server_stt_hears_and_commands_with_one_request(h):
    # mai 21:55: 오늘 밤 기본은 Jetson 마이크 → 서버 받아쓰기. 깨움 판정에 받은 결과를 명령에도 그대로 (서버 한 번).
    from foothold_agent.voice.runner import ServerSTT
    pcm = quiet(1) + tone(0.7) + quiet(1)
    relay = fake_relay([{**FORWARD, 'transcript': '헤이 풋홀드 앞으로 가'}])
    stt = ServerSTT(relay)
    io, clock, flow, a = make_runner(h, stt, stt.send, pcm=pcm)
    with LoopThread() as loop:
        r = Runner(io, flow, stt.send, a, loop, now=clock)
        r.run()
    assert len(relay.sent) == 1 and [o for k, o in r.log if k == 'command'] == ['done'], r.log


def test_server_stt_down_hears_nothing_and_never_moves(h):
    from foothold_agent.voice.runner import ServerSTT
    relay = fake_relay([RelayError('SERVER_UNREACHABLE')])
    stt = ServerSTT(relay)
    assert stt(tone(0.5)) == '' and len(relay.sent) == 1
    relay2 = fake_relay([{'transcript': '멈춰', 'command': 'stop'}, {'transcript': '다른 말', 'command': None}])
    stt2 = ServerSTT(relay2)
    a, b = tone(0.5), tone(0.6)
    assert stt2(a) == '멈춰' and stt2(b) == '다른 말'
    assert stt2.send(sound.to_wav(a))['command'] == 'stop' and len(relay2.sent) == 2  # 캐시에서 (한 번 쓰면 비움)


@pytest.mark.parametrize('said,want', [('헤이 풋홀드 앞으로 가', []), ('멈춰', ['stopped'])])
def test_queued_audio_from_before_a_control_change_is_stop_only(h, said, want):
    # Codex 7 ~ 10 차 P1: 바뀌기 전에 받아 큐에 쌓인 소리 (조각에 옛 세대가 붙음) 로는 움직이지 않는다. 정지는 그대로.
    relay = fake_relay([FORWARD])
    io, clock, flow, a = make_runner(h, scripted_local([said]), relay)
    a.mark = lambda: ('gen', 1)
    io.last_marks = frozenset({('gen', 0)})  # 모두 바뀌기 전에 받은 소리
    with LoopThread() as loop:
        r = Runner(io, flow, relay, a, loop, now=clock)
        for part in (quiet(0.5), tone(0.7), quiet(1)):
            for i in range(0, len(part), 3200):
                clock.t += 0.1
                r.feed(part[i:i + 3200])
    assert relay.sent == [] and [o for k, o in r.log if k == 'command'] == want, r.log


def test_addressed_stop_with_extra_words_is_stop():
    from foothold_agent.voice.wake import stop_said
    assert stop_said('헤이 풋홀드 제발 멈춰', NAMES) and stop_said('헤이 풋홀드, 정지해 줄래?', NAMES)
    assert not stop_said('제발 멈춰 줄래 아니 됐어', NAMES)  # 이름 없는 말은 엄격한 정지 꼴만


def test_stop_during_wake_echo_window_still_stops(h):
    # Codex 8 차 P2: 깨움 대답 직후 (메아리 창) 에 끝난 「멈춰」 는 정지. 다른 말은 깨운 창을 쓰지 않음.
    relay = fake_relay([])
    io, clock, flow, a = make_runner(h, scripted_local(['헤이 풋홀드', '멈춰']), relay)
    with LoopThread() as loop:
        r = Runner(io, flow, relay, a, loop, now=clock)
        for part in (quiet(1), tone(0.6), quiet(0.6)):
            for i in range(0, len(part), 3200):
                clock.t += 0.1
                r.feed(part[i:i + 3200])
        r.echo_until = clock.t + 5  # 메아리 창 안에서
        for part in (tone(0.5), quiet(0.6)):
            for i in range(0, len(part), 3200):
                clock.t += 0.1
                r.feed(part[i:i + 3200])
    assert [o for k, o in r.log if k == 'command'] == ['stopped'] and relay.sent == []


def test_attach_without_model_turns_voice_off_unless_server_is_explicit(h, monkeypatch):
    # mai 22:17 · Codex 8 차 P1: 모델이 없으면 깨우기 전 말을 서버로 올리지 않는다 (음성 끔 + 까닭).
    from foothold_agent.voice import runner as R
    monkeypatch.setattr(R, 'Local', lambda *a, **k: (_ for _ in ()).throw(ImportError('faster_whisper')))
    monkeypatch.setattr(R, 'make_io', lambda env, report: sound.Recorded([]))
    env = {'FOOTHOLD_VOICE_NAME': '풋홀드', 'FOOTHOLD_VOICE_IO': 'spool'}
    with LoopThread() as loop:
        assert R.attach(h.hub, env, token='t', ws_url='ws://127.0.0.1:8871/api/v1/agent/ws', loop=loop) is None
        r = R.attach(h.hub, {**env, 'FOOTHOLD_VOICE_STT': 'server'}, token='t', ws_url='ws://127.0.0.1:8871/api/v1/agent/ws', loop=loop)
        assert isinstance(r.flow.local, R.ServerSTT)
        r.close()


def test_utterance_crossing_a_control_change_is_stop_only(h):
    # Codex 9 · 10 차 P1: 앞쪽이 바뀌기 전 소리인 말은 뒤쪽이 새 세대여도 통째로 정지만 (작업 중이든 아니든).
    relay = fake_relay([FORWARD])
    io, clock, flow, a = make_runner(h, scripted_local(['헤이 풋홀드 앞으로 가']), relay)
    a.mark = lambda: ('gen', 1)
    with LoopThread() as loop:
        r = Runner(io, flow, relay, a, loop, now=clock)
        io.last_marks = frozenset({('gen', 1)})
        r.feed(quiet(0.5))
        speech = tone(0.7)
        io.last_marks = frozenset({('gen', 0)})
        r.feed(speech[:6400])
        io.last_marks = frozenset({('gen', 1)})
        r.feed(speech[6400:])
        for i in range(0, len(quiet(1)), 3200):
            r.feed(quiet(1)[i:i + 3200])
    assert relay.sent == [] and [k for k, _ in r.log] == []


def test_echo_window_starts_after_the_reply_is_played(h):
    # Codex 10 차 P2: 메아리 창은 실제로 다 낸 뒤부터 (늦게 난 대답의 메아리를 명령으로 받지 않게).
    relay = fake_relay([])
    io, clock, flow, a = make_runner(h, scripted_local([]), relay)
    gate, played = threading.Event(), threading.Event()

    def slow(pcm):
        gate.wait(5)
        clock.t += 10  # 대답이 10 s 늦게 끝남
        played.set()
    io.play = slow
    with LoopThread() as loop:
        r = Runner(io, flow, relay, a, loop, now=clock)
        r.say('wake')
        assert r.replying()
        gate.set()
        played.wait(5)
        r.play_q.put(None)
        r.player.join(5)
        assert not r.replying() and r.echo_until == pytest.approx(clock.t + 0.6)


def test_slow_speaker_does_not_block_the_mic_thread(h):
    # Codex 9 차 P1: 깨움 대답은 다른 스레드에서. 스피커가 느려도 feed 는 바로 돌아온다.
    import time as _t
    relay = fake_relay([])
    io, clock, flow, a = make_runner(h, scripted_local([]), relay)
    gate = threading.Event()
    io.play = lambda pcm: gate.wait(5)
    with LoopThread() as loop:
        r = Runner(io, flow, relay, a, loop, now=clock)
        t0 = _t.monotonic()
        r.say('wake')
        assert _t.monotonic() - t0 < 0.5 and r.replying()
        gate.set()
        r.play_q.put(None)
        r.player.join(5)


def test_attach_with_a_broken_model_turns_voice_off(h, monkeypatch):
    # Codex 10 차 P2: 모델 파일이 있어도 올리지 못하면 (깨짐) 음성 끔 + 까닭 no_model (조용히 멈추지 않게).
    from foothold_agent.voice import runner as R

    class Broken:
        def load(self):
            raise RuntimeError('corrupt model.bin')

        def __call__(self, pcm):
            raise AssertionError('not reached')
    monkeypatch.setattr(R, 'Local', lambda *a, **k: Broken())
    io = sound.Recorded([])
    monkeypatch.setattr(R, 'make_io', lambda env, report: io)
    env = {'FOOTHOLD_VOICE_NAME': '풋홀드', 'FOOTHOLD_VOICE_IO': 'spool'}
    with LoopThread() as loop:
        R.attach(h.hub, env, token='t', ws_url='ws://127.0.0.1:8871/api/v1/agent/ws', loop=loop)
        for _ in range(50):
            if [e for e in h.events if e.get('code') == 'VOICE_SOURCE']:
                break
            __import__('time').sleep(0.05)
    events = [e['data'] for e in h.events if e.get('code') == 'VOICE_SOURCE']
    assert events and events[-1].get('why') == 'no_model', events


def test_pre_roll_from_before_a_control_change_is_stop_only(h):
    # Codex 11 차 P1: 말 자르기가 말머리에 붙이는 앞 소리 (pre-roll) 가 바뀌기 전 소리면 그 말은 정지만.
    relay = fake_relay([FORWARD])
    io, clock, flow, a = make_runner(h, scripted_local(['헤이 풋홀드 앞으로 가']), relay)
    a.mark = lambda: ('gen', 1)
    with LoopThread() as loop:
        r = Runner(io, flow, relay, a, loop, now=clock)
        io.last_marks = frozenset({('gen', 1)})
        for i in range(0, len(quiet(0.5)), 3200):
            r.feed(quiet(0.5)[i:i + 3200])
        io.last_marks = frozenset({('gen', 0)})  # 말 바로 앞 조각은 바뀌기 전에 받은 소리
        r.feed(quiet(0.1))
        io.last_marks = frozenset({('gen', 1)})
        for part in (tone(0.7), quiet(1)):
            for i in range(0, len(part), 3200):
                r.feed(part[i:i + 3200])
    assert relay.sent == [] and [k for k, _ in r.log] == []


def test_wake_window_opens_after_the_wake_reply(h):
    # Codex 11 차 P2: 깨움 대답이 늦게 끝나도 명령을 받을 창은 대답 · 메아리 창 뒤로 다 남는다. 닫힌 창은 다시 열지 않는다.
    relay = fake_relay([])
    io, clock, flow, a = make_runner(h, scripted_local([]), relay)
    gate, played = threading.Event(), threading.Event()

    def slow(pcm):
        gate.wait(5)
        clock.t += 10
        played.set()
    io.play = slow
    with LoopThread() as loop:
        r = Runner(io, flow, relay, a, loop, now=clock)
        flow.until = clock.t + flow.listen_s
        r.say('wake')
        gate.set()
        played.wait(5)
        r.play_q.put(None)
        r.player.join(5)
        r.feed(quiet(0.1))  # 창은 마이크 스레드가 고친다
        assert flow.until == pytest.approx(clock.t + 0.6 + flow.listen_s)
        flow.until = None  # Codex 17 차 P2: 그 사이 닫힌 창은 대답이 끝나도 다시 열지 않음
        r.pending += 1
        r._played()
        r.feed(quiet(0.1))
        assert flow.until is None


def test_reply_echo_is_judged_by_capture_time(h):
    # Codex 12 차 P2: 받아쓰기가 밀려 메아리 창이 지난 뒤 처리돼도, 대답하는 동안 받은 소리는 명령으로 쓰지 않는다.
    relay = fake_relay([FORWARD])
    io, clock, flow, a = make_runner(h, scripted_local(['헤이 풋홀드', '앞으로 가']), relay)
    with LoopThread() as loop:
        r = Runner(io, flow, relay, a, loop, now=clock)
        for part in (quiet(1), tone(0.6), quiet(0.6)):  # 깨움 → 대답 (그 자리에서 냄)
            for i in range(0, len(part), 3200):
                clock.t += 0.1
                r.feed(part[i:i + 3200])
        said = clock.t - 0.05  # 대답하는 동안 받은 소리
        clock.t += 3  # 처리는 메아리 창 (0.6 s) 이 지난 뒤
        io.last_at = said
        for part in (tone(0.5), quiet(0.6)):
            for i in range(0, len(part), 3200):
                r.feed(part[i:i + 3200])
    assert relay.sent == [] and [o for k, o in r.log if k == 'command'] == []


def test_wake_window_is_not_expired_while_the_reply_is_pending(h):
    # Codex 12 차 P2: 대답이 깨운 창 (6 s) 보다 오래 걸려도 그동안 창을 닫지 않는다.
    relay = fake_relay([])
    io, clock, flow, a = make_runner(h, scripted_local([]), relay)
    with LoopThread() as loop:
        r = Runner(io, flow, relay, a, loop, now=clock)
        flow.until = clock.t + flow.listen_s
        r.pending = 1  # 대답을 아직 내는 중
        clock.t += 10
        r.feed(quiet(0.1))
        assert flow.until is not None and ('timeout', None) not in r.log


def test_capped_noise_segment_is_still_checked_for_stop(h):
    # Codex 13 차 P1: 소음이 바닥보다 커져 6 s 끝까지 「말」 로 이어진 덩이도 버리기 전에 정지 말은 본다 (움직임은 안 함).
    relay = fake_relay([FORWARD])
    io, clock, flow, a = make_runner(h, scripted_local(['멈춰']), relay)
    io.segmenter_opts = {'relearn': True}
    with LoopThread() as loop:
        r = Runner(io, flow, relay, a, loop, now=clock)
        pcm = quiet(0.5) + tone(6.5)
        for i in range(0, len(pcm), 3200):
            clock.t += 0.1
            r.feed(pcm[i:i + 3200])
    assert [o for k, o in r.log if k == 'command'] == ['stopped'] and relay.sent == []


def test_capped_noise_segment_never_moves(h):
    relay = fake_relay([FORWARD])
    io, clock, flow, a = make_runner(h, scripted_local(['헤이 풋홀드 앞으로 가']), relay)
    io.segmenter_opts = {'relearn': True}
    with LoopThread() as loop:
        r = Runner(io, flow, relay, a, loop, now=clock)
        pcm = quiet(0.5) + tone(6.5)
        for i in range(0, len(pcm), 3200):
            clock.t += 0.1
            r.feed(pcm[i:i + 3200])
    assert relay.sent == [] and [k for k, _ in r.log] == []


def test_command_captured_during_a_worker_reply_is_stop_only(h):
    # Codex 13 차 P1: 명령 스레드 대답 동안 받은 소리가 밀려 busy 뒤에 처리돼도 움직이지 않는다 (받은 시각으로).
    relay = fake_relay([FORWARD])
    io, clock, flow, a = make_runner(h, scripted_local(['헤이 풋홀드 앞으로 가']), relay)
    with LoopThread() as loop:
        r = Runner(io, flow, relay, a, loop, now=clock)
        r.say('done', worker=True)
        said = clock.t  # 대답하는 동안 받은 소리
        clock.t += 5  # 처리는 busy (0.6 s) 가 지난 뒤
        io.last_at = said
        for part in (quiet(0.3), tone(0.7), quiet(1)):
            for i in range(0, len(part), 3200):
                r.feed(part[i:i + 3200])
    assert relay.sent == [] and [k for k, _ in r.log] == []


def test_server_stt_failure_is_not_uploaded_again(h):
    # Codex 13 차 P2: 서버 받아쓰기가 실패한 말은 명령 처리 · 대체 길에서 다시 올리지 않는다.
    from foothold_agent.voice.runner import ServerSTT
    relay = fake_relay([RelayError('VOICE_BUSY'), FORWARD, FORWARD])
    stt = ServerSTT(relay)
    pcm = tone(0.5)
    assert stt(pcm) == '' and len(relay.sent) == 1
    with pytest.raises(RelayError):
        stt.send(sound.to_wav(pcm))
    assert stt(pcm) == '' and len(relay.sent) == 1


def test_speech_captured_while_a_command_runs_is_stop_only_even_if_processed_later(h):
    # Codex 14 차 P1: 앞 명령이 서버를 기다리는 동안 받아 밀린 이동 말은, 명령이 끝난 뒤 처리돼도 움직이지 않는다.
    relay = fake_relay([FORWARD])
    io, clock, flow, a = make_runner(h, scripted_local(['헤이 풋홀드 앞으로 가']), relay)
    with LoopThread() as loop:
        r = Runner(io, flow, relay, a, loop, now=clock)
        span = [clock.t, clock.t + 3, 'busy']  # 앞 명령이 돌던 때
        r.reply_spans.append(span)
        io.last_at = clock.t + 1  # 그때 받은 소리
        clock.t += 10  # 처리는 명령이 끝난 뒤
        for part in (quiet(0.3), tone(0.7), quiet(1)):
            for i in range(0, len(part), 3200):
                r.feed(part[i:i + 3200])
    assert relay.sent == [] and [k for k, _ in r.log] == []


def test_command_worker_records_its_busy_span(h):
    relay = fake_relay([FORWARD])
    io, clock, flow, a = make_runner(h, scripted_local(['헤이 풋홀드 앞으로 가']), relay)
    with LoopThread() as loop:
        r = Runner(io, flow, relay, a, loop, now=clock)
        for part in (quiet(0.5), tone(0.7), quiet(1)):
            for i in range(0, len(part), 3200):
                clock.t += 0.1
                r.feed(part[i:i + 3200])
        r.worker.join(5)
    spans = [sp for sp in r.reply_spans if sp[2] == 'busy']
    assert len(spans) == 1 and spans[0][1] is not None and spans[0][1] >= spans[0][0]


def test_stop_inside_long_noise_is_heard_before_the_cap(h):
    # Codex 14 차 P1: 소음이 바닥보다 커져 말이 끝나지 않아도 6 s 를 기다리지 않고 2 s 창에서 「멈춰」 를 본다.
    relay = fake_relay([])
    heard = []

    def local(pcm):
        heard.append(len(pcm))
        return '멈춰'
    io, clock, flow, a = make_runner(h, local, relay)
    with LoopThread() as loop:
        r = Runner(io, flow, relay, a, loop, now=clock)
        pcm = quiet(0.5) + tone(3.0)
        for i in range(0, len(pcm), 3200):
            clock.t += 0.1
            r.feed(pcm[i:i + 3200])
            if r.log:
                break
    assert [o for k, o in r.log if k == 'command'] == ['stopped'] and clock.t < 3.5
    assert heard and heard[0] == Runner.ROLL_FRAMES * 480 * 2


def test_server_stt_failure_expires_for_a_deliberate_replay(h):
    # Codex 14 차 P2: 실패 기억은 그 말 처리 동안만 (30 s). 나중에 같은 녹음을 다시 틀면 올린다.
    from foothold_agent.voice.runner import ServerSTT
    t = [0.0]
    relay = fake_relay([RelayError('VOICE_BUSY'), {'transcript': '멈춰', 'command': 'stop'}])
    stt = ServerSTT(relay, now=lambda: t[0])
    pcm = tone(0.5)
    assert stt(pcm) == '' and stt(pcm) == '' and len(relay.sent) == 1
    t[0] = 60
    assert stt(pcm) == '멈춰' and len(relay.sent) == 2


def test_utterance_captured_before_the_wake_reply_is_not_a_follow_up(h):
    # Codex 15 차 P1: 깨움 받아쓰기가 밀린 사이 깨움 대답 전에 받은 말은, 대답 뒤 처리돼도 깨운 뒤 명령으로 받지 않는다.
    relay = fake_relay([FORWARD])
    io, clock, flow, a = make_runner(h, scripted_local(['헤이 풋홀드', '앞으로 가']), relay)
    with LoopThread() as loop:
        r = Runner(io, flow, relay, a, loop, now=clock)
        io.last_at = 0.0
        for part in (quiet(1), tone(0.6), quiet(0.6)):  # 깨움 (대답은 그 자리에서 · 받은 시각 0.0 으로 둠)
            for i in range(0, len(part), 3200):
                clock.t += 0.1
                r.feed(part[i:i + 3200])
        assert [k for k, _ in r.log] == ['wake'] and r.follow_from > 0.0
        for part in (tone(0.5), quiet(0.6)):  # 받은 시각은 대답 전 (0.0)
            for i in range(0, len(part), 3200):
                clock.t += 0.1
                r.feed(part[i:i + 3200])
    assert relay.sent == [] and [o for k, o in r.log if k == 'command'] == []


def test_runner_tells_the_server_when_a_command_is_a_follow_up(h):
    # Codex 15 차 P2: 깨운 뒤 따로 한 말은 X-FH-Voice-Followup 1 (서버가 이름을 빼지 않음), 한숨 말은 0.
    sent = []

    def relay(wav, followup=None):
        sent.append(followup)
        return FORWARD
    for texts, pcm in ((['헤이 풋홀드', '앞으로 가'], quiet(1) + tone(0.7) + quiet(0.8) + tone(0.6) + quiet(1)),
                       (['헤이 풋홀드 앞으로 가'], quiet(1) + tone(0.7) + quiet(1))):
        io, clock, flow, a = make_runner(h, scripted_local(texts), relay, pcm=pcm)
        with LoopThread() as loop:
            r = Runner(io, flow, relay, a, loop, now=clock)
            r.run()
    assert sent == [True, False], sent


def test_stop_reply_echo_does_not_stop_again(h):
    # Codex 16 차 P2: 정지 대답 소리 (「정지했습니다」) 가 마이크로 다시 들어와도 또 정지하지 않는다.
    relay = fake_relay([])
    io, clock, flow, a = make_runner(h, scripted_local(['멈춰', '정지했습니다']), relay)
    with LoopThread() as loop:
        r = Runner(io, flow, relay, a, loop, now=clock)
        for part in (quiet(1), tone(0.5), quiet(0.6)):
            for i in range(0, len(part), 3200):
                clock.t += 0.1
                r.feed(part[i:i + 3200])
        assert [o for k, o in r.log if k == 'command'] == ['stopped'] and r.last_reply == 'stop'
        r.echo_until = clock.t + 5  # 정지 대답의 메아리 창 안
        for part in (tone(0.5), quiet(0.6)):
            for i in range(0, len(part), 3200):
                clock.t += 0.1
                r.feed(part[i:i + 3200])
    assert [o for k, o in r.log if k == 'command'] == ['stopped']


def test_pre_roll_start_time_counts_for_the_follow_up_check(h):
    # Codex 16 차 P1: 말머리 앞 소리 (앞 조각) 가 깨움 대답 끝보다 먼저 받은 것이면 깨운 뒤 명령으로 받지 않는다.
    relay = fake_relay([FORWARD])
    io, clock, flow, a = make_runner(h, scripted_local(['앞으로 가']), relay)
    with LoopThread() as loop:
        r = Runner(io, flow, relay, a, loop, now=clock)
        flow.until = clock.t + 100
        r.follow_from = 1.0  # 대답 · 메아리는 받은 시각 1.0 에 끝남
        io.last_at = 0.98  # 말 바로 앞 조각 (pre-roll 로 들어감)
        r.feed(quiet(0.1))
        for j, part in enumerate((tone(0.5), quiet(0.6))):
            for i in range(0, len(part), 3200):
                io.last_at = 1.1 + j + i / 32000
                r.feed(part[i:i + 3200])
    assert relay.sent == [] and [k for k, _ in r.log] == []


def test_server_stt_cache_keeps_the_utterance_context(h):
    # Codex 16 차 P2: 같은 소리라도 깨운 뒤 말인지 (followup) 가 다르면 받아 둔 서버 결과를 쓰지 않는다.
    from foothold_agent.voice.runner import ServerSTT
    seen = []

    def relay(wav, followup=None):
        seen.append(followup)
        return {'transcript': '왼쪽으로 돌아', 'command': 'turn_left' if followup else 'turn_around'}
    stt = ServerSTT(relay)
    pcm = tone(0.5)
    stt.followup = False
    assert stt(pcm) == '왼쪽으로 돌아'
    assert stt.send(sound.to_wav(pcm), followup=True)['command'] == 'turn_left' and seen == [False, True]


def test_fresh_stop_during_the_stop_reply_still_stops_without_replying_again(h):
    # Codex 17 차 P1: 정지 대답이 나는 동안 들은 「멈춰」 도 정지는 보낸다 (풀고 다시 움직였을 수 있음).
    # Codex 16 차 P2: 다만 대답은 다시 내지 않는다 (메아리 되풀이를 끊음).
    relay = fake_relay([])
    io, clock, flow, a = make_runner(h, scripted_local(['멈춰', '멈춰']), relay)
    with LoopThread() as loop:
        r = Runner(io, flow, relay, a, loop, now=clock)
        for part in (quiet(1), tone(0.5), quiet(0.6)):
            for i in range(0, len(part), 3200):
                clock.t += 0.1
                r.feed(part[i:i + 3200])
        played = len(io.played)
        r.echo_until = clock.t + 5  # 정지 대답의 메아리 창 안
        for part in (tone(0.5), quiet(0.6)):
            for i in range(0, len(part), 3200):
                clock.t += 0.1
                r.feed(part[i:i + 3200])
    assert [o for k, o in r.log if k == 'command'] == ['stopped', 'stopped'] and len(io.played) == played


def test_pre_roll_history_is_sized_by_samples_not_chunks(h):
    # Codex 17 차 P1: 20 ms 조각 (WebRTC) 이어도 말 자르기가 붙일 앞 소리 길이만큼 세대를 남긴다.
    relay = fake_relay([FORWARD])
    io, clock, flow, a = make_runner(h, scripted_local(['헤이 풋홀드 앞으로 가']), relay)
    gen = [0]
    a.mark = lambda: ('gen', gen[0])
    with LoopThread() as loop:
        r = Runner(io, flow, relay, a, loop, now=clock)
        pcm = quiet(0.5)
        for i in range(0, len(pcm), 640):  # 20 ms 조각
            io.last_marks = frozenset({('gen', 0)})
            r.feed(pcm[i:i + 640])
        gen[0] = 1  # 정지 · 풀기: 그 뒤 조각은 새 세대
        for part in (quiet(0.08), tone(0.7), quiet(1)):
            for i in range(0, len(part), 640):
                io.last_marks = frozenset({('gen', 1)})
                r.feed(part[i:i + 640])
    assert relay.sent == [] and [k for k, _ in r.log] == []


def test_server_stt_runner_does_not_move_by_default(h):
    # Codex 10 · 14 · 19 차 P1: 서버 받아쓰기는 마이크 스레드가 서버를 기다려 「멈춰」 를 따로 못 보므로 음성 이동은 하지 않는다.
    relay = fake_relay([FORWARD])
    io, clock, flow, a = make_runner(h, scripted_local(['헤이 풋홀드 앞으로 가']), relay,
                                     pcm=quiet(1) + tone(0.7) + quiet(1))
    with LoopThread() as loop:
        r = Runner(io, flow, relay, a, loop, now=clock)
        r.move_ok = False
        r.run()
    assert len(relay.sent) == 1 and [o for k, o in r.log if k == 'command'] == ['unsupported'], r.log


def test_attach_server_stt_is_stop_only_unless_moves_are_allowed(h, monkeypatch):
    from foothold_agent.voice import runner as R
    monkeypatch.setattr(R, 'Local', lambda *a, **k: (_ for _ in ()).throw(ImportError('faster_whisper')))
    monkeypatch.setattr(R, 'make_io', lambda env, report: sound.Recorded([]))
    env = {'FOOTHOLD_VOICE_NAME': '풋홀드', 'FOOTHOLD_VOICE_IO': 'spool', 'FOOTHOLD_VOICE_STT': 'server'}
    with LoopThread() as loop:
        r = R.attach(h.hub, env, token='t', ws_url='ws://127.0.0.1:8871/api/v1/agent/ws', loop=loop)
        assert r.move_ok is False
        r.close()
        r2 = R.attach(h.hub, {**env, 'FOOTHOLD_VOICE_SERVER_MOVE': '1'}, token='t', ws_url='ws://127.0.0.1:8871/api/v1/agent/ws', loop=loop)
        assert r2.move_ok is True
        r2.close()


def test_runner_close_does_not_wait_for_audio_teardown(h):
    # Codex 19 차 P1: 종료 정지가 소리 정리 (WebRTC 끊기) 를 기다리지 않게 close() 는 바로 돌아온다.
    import time as _t
    relay = fake_relay([])
    io, clock, flow, a = make_runner(h, scripted_local([]), relay)
    gate = threading.Event()
    io.close = lambda: gate.wait(5)
    with LoopThread() as loop:
        r = Runner(io, flow, relay, a, loop, now=clock)
        t0 = _t.monotonic()
        r.close()
        assert _t.monotonic() - t0 < 0.5 and r.closed
        gate.set()


def test_longer_alias_wins_a_tie_on_both_sides():
    # Codex 20 차 P2: 등록 이름 「풋홀드」 와 별명 「풋홀드 왼쪽으로」 가 같은 점수면 더 길게 맞춘 쪽 (순서와 상관없이).
    for names in (['풋홀드', '풋홀드 왼쪽으로'], ['풋홀드 왼쪽으로', '풋홀드']):
        assert match('헤이 풋홀드 왼쪽으로 돌아', names)[1] == '돌아', names


def test_alsa_stamps_capture_marks_on_its_own_thread(monkeypatch):
    # Codex 20 차 P1: alsa 도 읽는 스레드에서 조각마다 받은 순간의 세대 · 시각을 붙인다.
    import io as _io
    import threading as _th
    gate = _th.Event()

    class Out(_io.RawIOBase):
        def __init__(self):
            self.n = 0

        def read(self, size=-1):
            self.n += 1
            if self.n > 3:
                return b''
            if self.n == 3:
                gate.wait(2)
            return b'\0' * size

    class Proc:
        stdout = Out()

        def terminate(self):
            pass
    monkeypatch.setattr(sound.subprocess, 'Popen', lambda *a, **k: Proc())
    alsa = sound.Alsa()
    gen = ['g0']
    alsa.mark_fn = lambda: gen[0]
    it = alsa.chunks()
    next(it)
    first = (alsa.last_marks, alsa.last_at)
    gen[0] = 'g1'
    gate.set()
    rest = list(it)
    assert first[0] == {'g0'} and first[1] is not None and alsa.last_marks == {'g1'} and len(rest) == 2


def test_relay_failure_does_not_stop_on_a_stop_word_inside_the_name(h):
    # Codex 21 차 P2: 서버에 못 닿았을 때도 이름 안의 「정지」 (정지봇) 로 서지 않는다 (같은 stop_said).
    relay = fake_relay([RelayError('SERVER_UNREACHABLE')])
    io, clock, flow, a = make_runner(h, scripted_local([]), relay)
    flow.names = ['정지봇']
    with LoopThread() as loop:
        r = Runner(io, flow, relay, a, loop, now=clock)
        assert r.handle(tone(0.5), heard='헤이 정지봇 앞으로 가') == 'server_error'


def test_compound_stop_in_a_follow_up_is_local():
    # Codex 22 차 P1: 깨운 뒤 「앞으로 말고 멈춰」 는 서버를 거치지 않고 바로 정지 (서버가 죽어도). 이름 안의 「정지」 는 아님.
    from foothold_agent.voice.wake import stop_in_follow_up
    flow = Flow({b'1': '헤이 풋홀드', b'2': '앞으로 말고 멈춰'}.get, NAMES, now=Clock())
    assert flow.step(b'1') == ('wake', None)
    assert flow.step(b'2') == ('stop', b'2')
    assert stop_in_follow_up('헤이 정지봇 앞으로 가', ['정지봇']) is False
    assert stop_in_follow_up('그만 가', NAMES)


def test_relay_failure_on_a_follow_up_still_stops_on_a_compound_stop(h):
    relay = fake_relay([RelayError('SERVER_UNREACHABLE')])
    io, clock, flow, a = make_runner(h, scripted_local([]), relay)
    with LoopThread() as loop:
        r = Runner(io, flow, relay, a, loop, now=clock)
        assert r.handle(tone(0.5), heard='앞으로 말고 멈춰', followup=True) == 'stopped'


def test_codex23_stop_phrase_and_tie_order():
    # Codex 23 차 P2: 「정지하라」 도 이름 없이 정지 · 같은 점수의 이름 고르기는 순서에 안 흔들림 (반올림은 고른 뒤).
    from foothold_agent.voice.wake import stop_phrase
    assert stop_phrase('정지하라') and stop_phrase('정지해라')
    assert match('Hey botf 돌아', ['botx', 'bof']) == match('Hey botf 돌아', ['bof', 'botx'])


def test_stop_word_alias_is_never_stripped():
    # Codex 24 차 P1: 별명이 정지 말 그 자체 (「정지」) 면 이름으로 빼지 않는다. 「정지, 뒤로 가」 는 정지.
    from foothold_agent.voice.wake import match, stop_in_follow_up
    assert match('정지 뒤로 가', ['정지']) is None
    assert match('헤이 정지 뒤로 가', ['정지'])[1] == '뒤로가'  # 헤이로 분명히 부르면 이름 (Codex 26 차 P2)
    assert match('헤이 정지 멈춰', ['정지'])[1] == '멈춰'
    assert stop_in_follow_up('정지, 뒤로 가', ['정지'])
    assert match('헤이 정지봇 앞으로 가', ['정지봇']) is not None  # 정지 말이 섞인 이름은 그대로


def test_follow_up_stop_during_wake_echo_still_stops(h):
    # Codex 25 차 P1: 깨움 대답 · 메아리 창에서 한 「앞으로 말고 멈춰」 도 깨운 뒤 말의 정지 규칙으로 정지 (움직임은 막음).
    relay = fake_relay([])
    io, clock, flow, a = make_runner(h, scripted_local(['헤이 풋홀드', '앞으로 말고 멈춰']), relay)
    with LoopThread() as loop:
        r = Runner(io, flow, relay, a, loop, now=clock)
        for part in (quiet(1), tone(0.6), quiet(0.6)):
            for i in range(0, len(part), 3200):
                clock.t += 0.1
                r.feed(part[i:i + 3200])
        r.echo_until = clock.t + 5
        for part in (tone(0.5), quiet(0.6)):
            for i in range(0, len(part), 3200):
                clock.t += 0.1
                r.feed(part[i:i + 3200])
    assert [o for k, o in r.log if k == 'command'] == ['stopped'] and relay.sent == []


def test_old_buffered_movement_is_not_executed(h):
    # Codex 26 차 P1: 받은 지 MOVE_MAX_AGE_S 넘은 움직임 말은 움직이지 않는다 (정지는 그대로).
    relay = fake_relay([FORWARD])
    io, clock, flow, a = make_runner(h, scripted_local([]), relay)
    with LoopThread() as loop:
        r = Runner(io, flow, relay, a, loop, now=clock)
        clock.t = 100.0
        assert r.handle(tone(0.5), captured_at=100.0 - r.MOVE_MAX_AGE_S - 1) == 'stale'


def test_stop_key_remote_basename(tmp_path):
    # Codex 26 차 P3: --remote go2.key (폴더 없음) 도 mkdir -p '' 로 깨지지 않는다.
    import subprocess
    from foothold_agent.voice import go2_key
    env = tmp_path / 'foothold.env'
    go2_key.env_set(str(env), '0123456789abcdef0123456789abcdef')
    (tmp_path / 'w').mkdir()

    def local_ssh(argv, input=None, capture_output=True, timeout=30):
        return subprocess.run(['bash', '-c', argv[-1]], input=input, capture_output=True, timeout=timeout, cwd=tmp_path / 'w')
    code, said = go2_key.sync(str(env), 'h', remote='go2.key', run=local_ssh)
    assert code == 0, said
    assert (tmp_path / 'w' / 'go2.key').exists()


def test_leading_stop_phrase_beats_fuzzy_alias():
    # Codex 27 차 P1: 별명 「정지해용」 + 「정지해요, 뒤로 가」 는 정지 (인사 없이 정지 말로 시작하면 이름으로 빼지 않음).
    from foothold_agent.voice.wake import match, stop_in_follow_up
    assert match('정지해요, 뒤로 가', ['정지해용']) is None
    assert stop_in_follow_up('정지해요, 뒤로 가', ['정지해용'])


def test_movement_rechecks_age_on_the_hub_loop(h):
    # Codex 27 차 P2: 받아쓰기 뒤 Hub 큐에서 기다리다 기한을 넘기면 움직이기 직전에 다시 막는다.
    relay = fake_relay([FORWARD])
    io, clock, flow, a = make_runner(h, scripted_local([]), relay)
    with LoopThread() as loop:
        r = Runner(io, flow, relay, a, loop, now=clock)
        clock.t = 100.0
        orig = r._on_loop

        def late(job):
            clock.t += r.MOVE_MAX_AGE_S  # 큐에서 늦어짐
            return orig(job)
        r._on_loop = late
        assert r.handle(tone(0.5), captured_at=99.0) == 'stale'


def test_overlapping_aliases_keep_stop():
    # Codex 28 차 P1: 「풋홀드」 · 「풋홀드 정지」 둘 다 이름이면 「헤이 풋홀드 정지, 뒤로 가」 는 정지 (긴 별명이 정지를 먹지 않게).
    from foothold_agent.voice.wake import stop_said, stop_in_follow_up
    names = ['풋홀드', '풋홀드 정지']
    assert stop_said('헤이 풋홀드 정지, 뒤로 가', names)
    assert stop_in_follow_up('헤이 풋홀드 정지, 뒤로 가', names)


def test_spool_input_still_ages_movement(h):
    # Codex 28 차 P2: 받은 시각이 없는 입력 (spool) 도 말 끝을 받은 runner 시각으로 기한을 본다.
    relay = fake_relay([FORWARD])
    io, clock, flow, a = make_runner(h, scripted_local(['헤이 풋홀드 앞으로 가']), relay)
    seen = []
    with LoopThread() as loop:
        r = Runner(io, flow, relay, a, loop, now=clock)
        r.threaded_replies = False
        r.handle = lambda *args, **kw: seen.append(kw.get('captured_at'))
        for part in (quiet(1), tone(0.6), quiet(0.6)):
            for i in range(0, len(part), 3200):
                clock.t += 0.1
                r.feed(part[i:i + 3200])
        if r.worker is not None:
            r.worker.join(2)
    assert seen and seen[0] is not None


def test_voice_names_follow_the_server_limits():
    # Codex 29 차 P2: 서버가 받는 이름 (8 개 · 32 자) 만 깨움에 쓴다.
    from foothold_agent.voice.runner import voice_names
    many = ','.join(f'이름{i}' for i in range(10)) + ',' + '가' * 33
    assert voice_names({'FOOTHOLD_VOICE_NAME': many}) == [f'이름{i}' for i in range(8)]
    assert voice_names({'FOOTHOLD_VOICE_NAME': '가' * 33 + ',풋홀드'}) == ['풋홀드']


def test_mic_gap_blocks_pending_movement(h):
    # Codex 30 차 P1: 명령을 받아쓰는 동안 마이크가 끊기면 (b'') 그 움직임은 하지 않는다.
    relay = fake_relay([FORWARD])
    io, clock, flow, a = make_runner(h, scripted_local([]), relay)
    with LoopThread() as loop:
        r = Runner(io, flow, relay, a, loop, now=clock)
        clock.t = 100.0
        gap = r.mic_gap
        r.feed(b'')
        assert r.handle(tone(0.5), captured_at=100.0, mic=gap) == 'stale'


def test_loud_spell_does_not_hide_the_next_stop():
    # Codex 30 차 P1: 6 s 큰 소리로 바닥을 다시 잡은 뒤에도 소리가 잦아들면 바로 내려와 다음 말을 잡는다.
    import numpy as np
    from foothold_agent.voice.go2_dds import Go2Dds

    def rms(level, s):
        t = np.arange(int(16000 * s)) / 16000
        return (np.sin(2 * np.pi * 220 * t) * level * 2 ** 0.5).astype('<i2').tobytes()
    seg = Segmenter(**Go2Dds.segmenter_opts)
    out = []
    for pcm in (rms(360, 2), rms(770, 6.5), rms(360, 1.0), rms(650, 0.6), rms(360, 1.0)):
        for i in range(0, len(pcm), 3200):
            out += [c for c, capped in zip(seg.feed(pcm[i:i + 3200]), seg.capped) if not capped]
    assert out


def test_relay_sends_every_accepted_name():
    # Codex 30 차 P2: 받아들인 이름 8 개 (32 자) 를 모두 보낸다 (중간에서 자르지 않음).
    from urllib.parse import unquote
    from foothold_agent.voice.relay import Relay
    names = [chr(0xAC00 + i) * 32 for i in range(8)]
    assert unquote(Relay('https://x.example', 't', names=names).names).split(',') == names


def test_threshold_outside_the_shared_range_is_refused():
    # Codex 30 차 P2: 서버가 받는 범위 (0.5 ~ 0.95) 밖 문턱은 로봇도 쓰지 않는다 (기본 0.75).
    from foothold_agent.voice.runner import voice_threshold
    assert voice_threshold({'FOOTHOLD_VOICE_THRESHOLD': '0.98'}) == 0.75
    assert voice_threshold({'FOOTHOLD_VOICE_THRESHOLD': '0.8'}) == 0.8
    assert voice_threshold({'FOOTHOLD_VOICE_THRESHOLD': 'x'}) == 0.75


def test_mic_eof_invalidates_pending_moves(h):
    # Codex 31 차 P1: 소리 입력이 끝나면 (EOF) 받아쓰는 중인 움직임도 버린다 (worker 를 기다리기 전에).
    relay = fake_relay([])
    io, clock, flow, a = make_runner(h, scripted_local([]), relay)
    io.chunks = lambda: iter(())
    io.eof_is_loss = True  # 실제 마이크 (alsa) 처럼
    with LoopThread() as loop:
        r = Runner(io, flow, relay, a, loop, now=clock)
        before = r.mic_gap
        r.run()
    assert r.mic_gap > before


def test_old_webrtc_settings_keep_webrtc(monkeypatch):
    # Codex 31 차 P2: 예전에 go2 (WebRTC) 로 IP · 키 파일을 적어 둔 설치는 그대로 WebRTC.
    from foothold_agent.voice import go2_webrtc, runner as R
    monkeypatch.setattr(go2_webrtc, 'Go2Voice', lambda ip, key_file=None, report=None: ('webrtc', ip, key_file))
    assert R.make_io({'FOOTHOLD_VOICE_GO2_IP': '10.0.0.5'})[0] == 'webrtc'
    assert R.make_io({'FOOTHOLD_GO2_AES_KEY_FILE': '/k'})[0] == 'webrtc'


def test_mic_loss_cuts_an_active_voice_drive(h):
    # Codex 39 차 P1: 움직이는 중에 마이크가 끊기면 (정지를 못 들음) 바로 0 을 내고 멈춘다.
    a = actor(h)

    async def sleep(s):
        h.clock.t = round(h.clock.t + s, 6)
        h.state(False)
        h.hub.tick()
        if h.clock.t > 0.5:
            a.interrupt()
    a.sleep = sleep
    assert run(h, a.execute(FORWARD)) == 'interrupted'
    assert h.outputs[-1].velocity in (Z, (0, 0, 0))


def test_one_quiet_frame_does_not_drop_the_noise_floor():
    # Codex 39 차 P2: 조용한 틀 하나로 바닥 소음을 내리지 않는다 (몇 틀 이어질 때만).
    import numpy as np
    from foothold_agent.voice.go2_dds import Go2Dds

    def rms(level, s):
        t = np.arange(int(16000 * s)) / 16000
        return (np.sin(2 * np.pi * 220 * t) * level * 2 ** 0.5).astype('<i2').tobytes()
    seg = Segmenter(**Go2Dds.segmenter_opts)
    out = []
    for pcm in (rms(360, 2), b'\0\0' * 480, rms(360, 2), rms(650, 0.6), rms(360, 1.0)):
        for i in range(0, len(pcm), 3200):
            out += list(zip(seg.feed(pcm[i:i + 3200]), seg.capped))
    assert any(not capped for _, capped in out)


def test_mic_loss_during_drive_startup_is_kept(h):
    # Codex 40 차 P1: 검사 뒤 · 첫 0 을 내는 사이에 마이크가 끊겨도 움직이지 않는다 (받은 때의 세대로 본다).
    a = actor(h)
    gen = [0]
    a.mic_now = lambda: gen[0]
    gen[0] = 1  # 검사 (mic=0) 뒤에 끊김
    assert run(h, a.execute(FORWARD, mic=0)) == 'interrupted'
    assert all(o.velocity in (Z, (0, 0, 0)) for o in h.outputs)

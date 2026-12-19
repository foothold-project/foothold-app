"""A24 로봇 이름 부르기: 깨우기 말 판정 · 말 끊기 · 조종권 규칙 (폰과 같은 Hub 문) · 녹음 파일 흐름.

녹음 파일은 로컬 TTS (facebook/mms-tts-kor) 로 만든 /home/jay/data/foothold-app-final/voice-a24/audio/*.wav.
실제 받아쓰기 (faster-whisper) 시험은 모델 · 파일이 없으면 건너뛴다.
"""
import asyncio
import io
import json
import os
from pathlib import Path
import threading

import pytest

from test_phone import Harness
from foothold_agent.safety.core import Z
from foothold_agent.voice import sound
from foothold_agent.voice.actor import Actor
from foothold_agent.voice.relay import Relay, RelayError, origin_from_ws
from foothold_agent.voice.runner import Runner
from foothold_agent.voice.wake import Flow, Segmenter, match, stop_said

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


@pytest.mark.parametrize('text, woke', [
    ('풋홀드.', False), ('풋홀드 앞으로 가', False),  # 이름만: 안내 글 탓에 「돌아」 를 「풋홀드.」 로 적은 헛깨움 (12/03)
    ('헤이 풋홀드.', True), ('해이풋홀드', True), ('비이 풋홀드', True), ('Hey 풋홀드', True), ('하이, 풋홀드', True),
    ('에이 풋홀드 앞으로 가', True), ('헤이 폿폴드', True), ('돌아', False),
])
def test_wake_needs_the_greeting(text, woke):
    assert (match(text, NAMES, greeting=True) is not None) == woke
    flow = Flow(lambda pcm: text, NAMES, now=Clock())
    assert (flow.step(b'x')[0] != 'ignore') == woke


def test_name_only_still_strips_the_name_and_stops():
    from foothold_agent.voice.wake import stop_said
    assert match('풋홀드 앞으로 가', NAMES)[1] == '앞으로가'  # 서버가 명령에서 이름을 뺄 때 (greeting 없음) 는 그대로
    assert stop_said('풋홀드 멈춰', NAMES)  # 정지는 이름만 불러도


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
                                   'reason': '음성으로 전진함 · 들은 말 앞으로 가'}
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
    assert voice_events(h)[-1]['reason'] == '음성 명령 거절 · 다른 사람이 조종 중'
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


def test_interrupted_reason_names_the_motion_without_guessing_why():
    """app-design 12/01: 까닭은 하나만. 'interrupted' 는 정지인지 조종권 바뀜인지 싣지 않으므로 까닭 없는 꼴."""
    from foothold_agent.voice.actor import voice_reason
    assert voice_reason('interrupted', 'forward', '앞으로 가') == '음성 전진 멈춤 · 들은 말 앞으로 가'


def test_unknown_and_app_only_commands_do_nothing(h):
    a = actor(h)
    before = len(h.outputs)
    assert run(h, a.execute({'transcript': '안녕하세요', 'command': None})) == 'unknown'
    assert run(h, a.execute({'transcript': '복귀', 'command': 'return', 'run_op': 'return'})) == 'unsupported'
    assert run(h, a.execute({'transcript': '앉아', 'command': 'sit', 'posture': 'stand_down'})) == 'unsupported'
    assert not moved(h, before) and [e['outcome'] for e in voice_events(h)] == ['unknown', 'unsupported', 'unsupported']


@pytest.mark.parametrize('action', ['Stretch', 'Hello', 'Heart', 'Greet'])
def test_spoken_action_forwards_to_screen_only(h, action):
    forwarded = []

    class Opener:
        def open(self, request, timeout):
            assert request.full_url == 'https://example.test/api/v1/agent/voice/command'
            assert request.get_method() == 'POST'
            forwarded.append(json.loads(request.data))
            return io.BytesIO(b'{"delivered":true,"reason":null}')

    relay = Relay('https://example.test', 'fake-agent-token', opener=Opener())
    a = Actor(h.hub, forward=relay.command)
    voice = {'transcript': '해 줘', 'command': action, 'action': action}
    expected = {'command': action, 'transcript': '해 줘'}
    before = len(h.outputs)
    assert run(h, a.execute(voice, mark=a.mark())) == 'sent'
    assert forwarded == [expected]
    assert all(output.kind == 'apply' and output.velocity == Z for output in h.outputs[before:])
    assert h.hub.owner is None

    mark = a.mark()
    h.hub.stop(cause='user_stop')
    assert run(h, a.execute(voice, mark=mark)) == 'stale'
    assert run(h, a.execute(voice, mark=a.mark())) == 'latched'
    assert forwarded == [expected]


@pytest.mark.parametrize('reply, outcome', [(b'{"delivered":true,"reason":"voice"}', 'sent'),
                                            (b'{"delivered":false,"reason":"not_seen"}', 'not_seen'),
                                            (b'{"delivered":false,"reason":"no_depth"}', 'no_depth')])
def test_spoken_object_goal_forwards_the_name(h, reply, outcome):
    """「가방으로 가」 (detect-2216): 몸은 로봇이 움직이지 않고 서버에 이름을 올린다. 못 보면 그 까닭 그대로."""
    forwarded = []

    class Opener:
        def open(self, request, timeout):
            forwarded.append(json.loads(request.data))
            return io.BytesIO(reply)

    a = Actor(h.hub, forward=Relay('https://example.test', 'fake-agent-token', opener=Opener()).command)
    before = len(h.outputs)
    assert run(h, a.execute({'transcript': '가방으로 가', 'command': 'go_to', 'target': '가방'}, mark=a.mark())) == outcome
    assert forwarded == [{'command': 'go_to', 'transcript': '가방으로 가', 'target': '가방'}]
    assert all(output.kind == 'apply' and output.velocity == Z for output in h.outputs[before:])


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


def test_runner_app_reply_takes_the_contract_cues_instead_of_the_body(h):
    """integ 8c09f7aac (대답을 앱으로) 가 Jetson 소리 실 구조에서도: 깨움 · 한 일 대답은 앱으로, 본체 스피커는 조용."""
    pcm = quiet(1) + tone(0.7) + quiet(0.8) + tone(0.6) + quiet(1)
    relay = fake_relay([FORWARD])
    io, clock, flow, a = make_runner(h, scripted_local(['헤이 풋홀드']), relay, pcm=pcm)
    cues = []
    with LoopThread() as loop:
        r = Runner(io, flow, relay, a, loop, now=clock, app_reply=lambda cue: cues.append(cue) or True)
        r.run()
    assert [k for k, _ in r.log] == ['wake', 'command'] and r.log[-1][1] == 'done'
    assert cues == ['wake', 'done'] and io.played == []
    r.app_reply = lambda cue: False  # 앱이 안 받으면 (설정 body) 본체로
    assert r.say('sent', 'sent', 'sent') and len(io.played) == 1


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


def test_bare_stop_following_stops_the_idle_robot_mic():
    """「그만 따라와」 만 말해도 대기 중 로봇 마이크가 바로 정지 (Codex 05:40 막음 1 · 따라와 는 정지 아님)."""
    flow = Flow({b'1': '그만 따라와', b'2': '따라와', b'3': '그만 따라와요'}.get, NAMES, now=Clock())
    assert flow.step(b'1') == ('stop', b'1')
    assert flow.step(b'2')[0] != 'stop'
    assert flow.step(b'3') == ('stop', b'3')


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


def test_unknown_speech_reason_says_not_understood(h):
    a = actor(h)
    assert run(h, a.execute({'transcript': '음 그러니까', 'command': None})) == 'unknown'
    assert voice_events(h)[-1]['reason'] == '음성 못 알아들음 · 들은 말 음 그러니까'
@pytest.mark.parametrize('said,want', [('헤이 풋홀드 앞으로 가', []), ('멈춰', ['stopped'])])
def test_control_change_mid_utterance_is_stop_only(h, said, want):
    # Codex 5 차 P1: 말 도중 정지 · 풀기 · 반납이 끼면 그 말로는 움직이지 않는다.
    # Codex 6 차 P1: 그래도 그 말이 정지면 정지는 그대로 (조종권이 넘어가는 순간의 「멈춰」 를 버리지 않음).
    relay = fake_relay([FORWARD])
    io, clock, flow, a = make_runner(h, scripted_local([said]), relay)
    gen, marks = [0], []
    a.mark = lambda: ('gen', gen[0])
    io.boundary = lambda: marks.append(True)
    with LoopThread() as loop:
        r = Runner(io, flow, relay, a, loop, now=clock)
        pcm = tone(0.7) + quiet(1)
        for i in range(0, len(pcm), 3200):
            if i == 3200 * 3:
                gen[0] += 1  # 말 도중 남이 쥠 · 풀기
            clock.t += 0.1
            r.feed(pcm[i:i + 3200])
        assert marks == [True] and r.stop_only_backlog  # 경계가 나올 때까지 쌓인 소리는 정지만 (Codex 7 차 P1)
        r.feed(None)
        assert not r.stop_only_backlog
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


def test_mic_queue_drop_keeps_the_wake_window(h):
    # Go2 X 12/03 19:00 (wake-1203): 받아쓰기 14 s 동안 마이크 줄이 넘쳐 Go2Dds 가 끊김을 알리자 막 연 깨운 창이 닫혀
    # 「네」 뒤 「앞으로 가」 를 버렸다. 줄 넘침 (MIC_DROP) 은 듣던 말만 버리고 깨운 창은 둔다 (소리 길 끊김 b'' 는 위 시험대로 닫음).
    relay = fake_relay([FORWARD])
    io, clock, flow, a = make_runner(h, scripted_local(['헤이 풋홀드', '앞으로 가']), relay)
    with LoopThread() as loop:
        r = Runner(io, flow, relay, a, loop, now=clock)

        def feed(part):
            for i in range(0, len(part), 3200):
                clock.t += 0.1
                r.feed(part[i:i + 3200])
        feed(quiet(0.5) + tone(0.7) + quiet(1.0))
        assert flow.until is not None
        r.feed(sound.MIC_DROP)
        assert flow.until is not None
        feed(tone(0.6) + quiet(1.0))
        if r.worker:
            r.worker.join(5)
    assert [k for k, _ in r.log] == ['wake', 'command'] and len(relay.sent) == 1


def test_wake_window_opens_at_wake_and_lasts_until_six_seconds_after_the_ack():
    # 팀장 19:3x: 깨운 창 6 초는 「네」 가 끝난 때부터. 「네」 가 줄에서 늦게 끝나도 그 뒤 6 초 안의 명령을 받는다.
    # 팀장 12/07 03:34: 창은 깨운 순간 열려 「네」 를 내는 동안 끝난 명령도 받는다 (대답 길이 + 6 초, 끝나면 끝 + 6 초까지 늘림)
    from types import SimpleNamespace
    gate, done = threading.Event(), threading.Event()
    clock = [100.]
    d = iter(['헤이 풋홀드', '앞으로 가'])
    with LoopThread() as loop:
        io = SimpleNamespace(play=lambda pcm: gate.wait(2), close=lambda: None, chunks=lambda: iter([b'a']))
        flow = Flow(lambda u: next(d), NAMES, now=lambda: clock[0])
        r = Runner(io, flow, lambda _: None, SimpleNamespace(execute=None), loop, now=lambda: clock[0], speaker_thread=True)
        r.segmenter = SimpleNamespace(speaking=False, feed=lambda _: [bytes(1920)])
        r.replies = SimpleNamespace(pcm=lambda *names, **kwargs: names[0].encode())
        r._mark_now = lambda: (1,)
        r._watch = lambda **kwargs: None
        heard = []
        r.handle = lambda audio, mark, transcript: heard.append(transcript)
        wake_done = r._wake_done
        r._wake_done = lambda ok: (wake_done(ok), done.set())
        r.feed(b'first')
        assert flow.until == 100.0 + len(b'wake') / 2 / 16000 + flow.listen_s, '깨운 순간 창이 열린다'
        assert r.acking
        clock[0] = 109.0   # 「네」 가 줄에서 9 초 걸려 끝남 (옛 판이면 받아쓰기 끝 + 6 초 = 106 에 창이 닫혔음)
        gate.set()
        assert done.wait(2)
        assert flow.until == 115.0 and r.echo_until == 109.6 and not r.acking
        clock[0] = 113.0
        r.feed(b'second')
        if r.worker:
            r.worker.join(2)
        r.speaker.close()
    assert heard == ['앞으로 가']


def test_each_utterance_leaves_one_line_with_stt_time_backlog_and_window(caplog):
    # 팀장 12/03 21:19: 깨움 대답이 3 초 · 5~7 초 · 무반응으로 섞이는데 기록에는 깨움 줄만 있어 까닭을 잴 수 없었다.
    # 말마다 받아쓰기 시간 · 쌓인 마이크 소리 · 정지만 까닭 · 깨운 창을 한 줄로 남긴다. 말 글은 깨움 판정 줄만 (12/07 16:49 · 별칭 모으기),
    # 깨운 창 안 명령 글은 남기지 않는다 (mai 22:36)
    import logging
    from types import SimpleNamespace
    gate, done = threading.Event(), threading.Event()
    clock = [100.]
    texts = ['헤이 풋홀드', '앞으로 가']
    d = iter(texts)

    def stt(u):
        clock[0] += 2.5   # 받아쓰기 2.5 초
        return next(d)
    with LoopThread() as loop, caplog.at_level(logging.WARNING):
        io = SimpleNamespace(play=lambda pcm: gate.wait(2), close=lambda: None, chunks=lambda: iter([b'a']),
                             backlog_s=lambda: 3.2)
        flow = Flow(stt, NAMES, now=lambda: clock[0])
        r = Runner(io, flow, lambda _: None, SimpleNamespace(execute=None), loop, now=lambda: clock[0], speaker_thread=True)
        r.segmenter = SimpleNamespace(speaking=False, feed=lambda _: [bytes(1920)])
        r.replies = SimpleNamespace(pcm=lambda *names, **kwargs: names[0].encode())
        r._mark_now = lambda: (1,)
        r._watch = lambda **kwargs: None
        r.handle = lambda audio, mark, transcript: None
        wake_done = r._wake_done
        r._wake_done = lambda ok: (wake_done(ok), done.set())
        r.feed(b'first')
        gate.set()
        assert done.wait(2)
        r.feed(b'second')   # 「네」 메아리 0.6 s 안이지만 깨운 창 안: 명령
        if r.worker:
            r.worker.join(2)
        r.speaker.close()
    lines = [rec.getMessage() for rec in caplog.records if rec.getMessage().startswith('voice ')]
    assert any(line.startswith('voice utterance kind=wake stt_ms=2500 backlog_s=3.2 stop_only=- window=6.0s')
               for line in lines), lines
    assert 'voice wake ack played=True window=6.0s' in lines
    # 「네」 메아리 0.6 s 안에 끝난 말도 깨운 창 안이면 명령 (팀장 12/07 03:34 「다음 명령에 무조건 행동」)
    assert any(line.startswith('voice utterance kind=command stt_ms=2500 backlog_s=3.2 stop_only=-')
               for line in lines), lines
    assert [line for line in lines if 'fast=' in line] == [
        'voice utterance kind=wake stt_ms=2500 backlog_s=3.2 stop_only=- window=6.0s fast=#5:1.00']  # 글은 기본으로 남기지 않음 (Codex f3a3)
    assert not [line for line in lines if '앞으로 가' in line]


def test_ack_that_never_played_does_not_open_the_window():
    # 「네」 를 못 냈으면 (정지가 줄을 비움 · 스피커 거절) 사람은 못 들었으니 깨운 창을 열지 않는다. 그새 닫힌 창도 다시 열지 않는다
    from foothold_agent.voice import runner as R
    flow = Flow(lambda u: '', NAMES, now=Clock())
    r = object.__new__(R.Runner)
    r.flow, r.now, r.lock = flow, lambda: 50.0, threading.RLock()
    r.acking = True
    flow.until = 52.0
    r._wake_done(False)
    assert flow.until is None and not r.acking
    r._wake_done(True)
    assert flow.until is None
    flow.until = 48.0   # 깨운 순간 연 창 (대답 길이 + 6 초) 이 「네」 가 줄에서 늦게 끝나 먼저 닫히려 함: 끝 + 6 초까지 늘림
    r._wake_done(True)
    assert flow.until == 50.0 + flow.listen_s
    flow.until = 60.0   # 이미 더 긴 창은 줄이지 않는다
    r._wake_done(True)
    assert flow.until == 60.0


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
        assert r.segmenter.speaking and r.echo_until > clock.t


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


def test_two_boundaries_keep_backlog_stop_only_until_the_last(h):
    # Codex 8 차 P1: 경계가 둘이면 둘 다 나올 때까지 정지만.
    relay = fake_relay([])
    io, clock, flow, a = make_runner(h, scripted_local([]), relay)
    gen = [0]
    a.mark = lambda: ('gen', gen[0])
    io.boundary = lambda: None
    with LoopThread() as loop:
        r = Runner(io, flow, relay, a, loop, now=clock)
        for g in (0, 1, 2):
            gen[0] = g
            r.feed(quiet(0.1))
        assert r.stop_only_backlog == 2
        r.feed(None)
        assert r.stop_only_backlog == 1
        r.feed(None)
        assert r.stop_only_backlog == 0


def test_addressed_stop_with_extra_words_is_stop():
    from foothold_agent.voice.wake import stop_said
    assert stop_said('헤이 풋홀드 제발 멈춰', NAMES) and stop_said('헤이 풋홀드, 정지해 줄래?', NAMES)
    # 팀장 12/07 08:56: 말 어디에든 정지 낱말이 있으면 정지가 이긴다 (예전: 이름 없는 말은 엄격한 정지 꼴만)
    assert stop_said('제발 멈춰 줄래 아니 됐어', NAMES)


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


def test_attach_without_model_turns_listening_off_unless_server_is_explicit(h, monkeypatch):
    # mai 22:17 · Codex 8 차 P1: 모델이 없으면 깨우기 전 말을 서버로 올리지 않는다 (알아듣기 끔 + 까닭).
    # 12/05: 그래도 알림 말 (켜짐 인사 · 리모컨 · 정지) 은 낸다. 알아듣기는 귀 막은 받아쓰기 (_deaf) · 부를 이름 없음.
    from foothold_agent.voice import runner as R
    monkeypatch.setattr(R, 'Local', lambda *a, **k: (_ for _ in ()).throw(ImportError('faster_whisper')))
    monkeypatch.setattr(R, 'make_io', lambda env, report: sound.Recorded([]))
    env = {'FOOTHOLD_VOICE_NAME': '풋홀드', 'FOOTHOLD_VOICE_IO': 'spool'}
    with LoopThread() as loop:
        cues = R.attach(h.hub, env, token='t', ws_url='ws://127.0.0.1:8871/api/v1/agent/ws', loop=loop)
        assert cues.flow.local is R._deaf and cues.flow.names == []
        cues.close()
        assert R.attach(h.hub, {'FOOTHOLD_VOICE_IO': 'spool'}, token='t', ws_url='ws://127.0.0.1:8871/api/v1/agent/ws', loop=loop) is None  # 이름 · 설치 말 둘 다 없음
        quiet = R.attach(h.hub, {'FOOTHOLD_VOICE_IO': 'spool', 'FOOTHOLD_SETUP_VOICE': '1'}, token='t', ws_url='ws://127.0.0.1:8871/api/v1/agent/ws', loop=loop)
        assert quiet.flow.local is R._deaf and quiet.flow.names == []  # 묶음 설치 (EDU): 이름 없어도 알림 말
        quiet.close()
        named_local = R.attach(h.hub, {**env, 'FOOTHOLD_VOICE_STT': 'local'}, token='t',
                               ws_url='ws://127.0.0.1:8871/api/v1/agent/ws', loop=loop)
        assert named_local.flow.local is R._deaf  # Go2 X 덧붙임 설정 local 명시 + 모델 없음: 예외 대신 알림 말만
        named_local.close()
        r = R.attach(h.hub, {**env, 'FOOTHOLD_VOICE_STT': 'server'}, token='t', ws_url='ws://127.0.0.1:8871/api/v1/agent/ws', loop=loop)
        assert isinstance(r.flow.local, R.ServerSTT)
        r.close()


def test_decision_window_can_be_twenty_seconds():
    # Go2 X 12/03 「헤이 풋홀드」 받아쓰기 13.4 ~ 16.2 s: faster-whisper 가 한 마디를 30 초 (3000 프레임) 로 채워 인코딩했다.
    # 기본은 30 초 창 (정지 우선). FOOTHOLD_VOICE_DECIDE_FRAMES=2000 이면 20 초 창 (wake-1203 REPORT-FIX.md)
    pytest.importorskip('faster_whisper')
    import numpy as np
    import faster_whisper.transcribe as fwt
    from faster_whisper.audio import pad_or_trim
    from foothold_agent.voice import runner as R
    before = fwt.pad_or_trim
    fwt.pad_or_trim = pad_or_trim   # 같은 프로세스의 Local (모듈 fixture) 이 이미 감쌌을 수 있다
    try:
        assert R.short_window() is True
        assert fwt.pad_or_trim(np.zeros((80, 270)), 3000).shape == (80, 3000), '창을 바꾸지 않으면 30 초 그대로'
        R.WINDOW[0] = 2000
        try:
            assert fwt.pad_or_trim(np.zeros((80, 101)), 3000).shape == (80, 2000)
        finally:
            R.WINDOW[0] = 3000
        assert R.short_window() is False, '두 번 감싸지 않는다'
    finally:
        fwt.pad_or_trim = before
    assert pad_or_trim(np.zeros((80, 270))).shape == (80, 3000)
    # 한 마디 상한 (자르개 max_s + 앞 여유) 이 창 안에 든다
    from foothold_agent.voice.wake import FRAME, RATE
    seg = Segmenter()
    assert R.DECIDE_FRAMES == 3000
    assert (seg.max_frames + seg.pre + 2) * FRAME / RATE <= 1000 / 100, '가장 짧게 둘 수 있는 창 (1000) 보다 긴 말은 잘린다'


def test_each_decision_uses_the_configured_window():
    import numpy as np
    from foothold_agent.voice import runner as R
    local = object.__new__(R.Local)
    local.names, local.short, local.thread, local.decide_frames = NAMES, True, None, 2000
    local.lock, local.run_lock, local.model = threading.Lock(), threading.Lock(), object()
    windows = []
    local._transcribe = lambda samples: (windows.append(R.WINDOW[0]), '헤이 풋홀드 멈춰.')[1]
    assert local(np.zeros(16000, dtype=np.int16).tobytes()) == '헤이 풋홀드 멈춰.'
    assert local(np.zeros(32000, dtype=np.int16).tobytes()) == '헤이 풋홀드 멈춰.'
    assert windows == [2000, 2000] and R.WINDOW[0] == 3000
    local.short = False   # 모르는 faster-whisper: 30 초 창
    local(np.zeros(16000, dtype=np.int16).tobytes())
    assert windows[-1] == 3000


@pytest.mark.parametrize('short, again', [
    ('헤이 풋홀드, 헤이 풋홀드,', True),            # 짧은 창 되풀이 (A24 wake.wav, 실제 모델)
    ('헤이 풋홀드, 멈춰, 정지, 전진, 앞으로 가.', True),  # 안내 글 되읽기
    ('개이, 퍽폴드, 멈춰.', False),                 # 정지 낱말이 있으면 이름이 틀려도 정지 (팀장 12/07 08:56 · 예전엔 되읽기)
    ('이 부폴드 앞쪽에 장애물이 있어서', True),       # 깨움 문턱 아래 이름 비슷함
    ('', True),                                     # 빈 글 (DDS 반례 stop-miss-0-69 를 20 초 창이 '' 로)
    ('헤이 풋홀드먼', True),                          # 이름 뒤 한 글자 (stop-miss-1-31 「멈춰」 를 잘라 적음)
    ('헤이 풋홀드', False), ('헤이 풋홀드 멈춰.', False), ('헤이 풋홀드 앞으로', False), ('멈춰', False), ('안녕하세요.', False),
])
def test_doubtful_short_text_is_heard_again_with_thirty_seconds(short, again):
    import numpy as np
    from foothold_agent.voice import runner as R
    local = object.__new__(R.Local)
    local.names, local.short, local.thread, local.decide_frames = NAMES, True, None, 2000
    local.lock, local.run_lock, local.model = threading.Lock(), threading.Lock(), object()
    windows = []
    local._transcribe = lambda samples: (windows.append(R.WINDOW[0]), short if R.WINDOW[0] < 3000 else '30')[1]
    got = local(np.zeros(16000, dtype=np.int16).tobytes())
    assert (got, windows) == (('30', [2000, 3000]) if again else (short, [2000]))


def test_stt_thread_runs_the_model_on_its_own_pinned_thread():
    # 받아쓰기는 attach 가 만든 실 (코어 5 · nice 0) 에서. 마이크 실은 기다리기만 하고 예외는 그대로 받는다
    from foothold_agent.voice import runner as R
    seen = []
    t = R.SttThread()
    assert t.call(lambda: seen.append(threading.current_thread().name) or 7) == 7 and seen == ['fh-voice-stt']
    with pytest.raises(ValueError):
        t.call(lambda: (_ for _ in ()).throw(ValueError('x')))
    local = object.__new__(R.Local)
    local.thread = t
    local._call = lambda pcm: threading.current_thread().name
    assert local(b'') == 'fh-voice-stt'


# ---------------------------------------------------------------- 헛 「네」 뒤 다음 말 (Codex 6 차 반려)

class _Decoder:
    """빠른 창 · 30 초 창 받아쓰기를 차례로 돌려준다. quick=None 이면 빠른 응답 없음 (대조군)."""
    def __init__(self, texts, quick):
        self.texts, self.quick_text = iter(texts), quick
        self.quick = (lambda audio: self.quick_text) if quick is not None else None

    def __call__(self, audio):
        return next(self.texts)


def _false_ack_runner(loop, decoder, clock):
    from types import SimpleNamespace
    heard, played = [], []

    async def execute(result):
        heard.append(result['command'])
        return 'stopped'
    io = SimpleNamespace(play=played.append, close=lambda: None, chunks=lambda: iter([b'a']))
    flow = Flow(decoder, NAMES, now=lambda: clock[0])
    r = Runner(io, flow, lambda _: None, SimpleNamespace(execute=execute), loop, now=lambda: clock[0])
    r.segmenter = SimpleNamespace(speaking=False, feed=lambda _: [bytes(1920)])
    r.replies = SimpleNamespace(pcm=lambda *names, **kwargs: names[0].encode())
    r._mark_now = lambda: (1,)
    r._watch = lambda **kwargs: None
    r.handle = lambda audio, mark, transcript: heard.append(transcript)
    return r, heard, played


@pytest.mark.parametrize('quick', [None])  # 빠른 창 (Local.quick) 은 wake-1203 에서 뺌 (판정 20 초 창 · 마이크 실 시간을 늘리지 않게)
@pytest.mark.parametrize('after, second, expected', [
    (.3, '헤이 풋홀드 앞으로', ['헤이 풋홀드 앞으로']),   # 이름 붙인 명령: 빠른 응답 유무와 관계없이 처리
    (.8, '앞으로', []),                                  # 이름 없는 명령: 30 초 창이 깨움을 못 들었으니 둘 다 버림
    (.3, '멈춰', ['stop']),                              # 정지는 언제나
])
def test_next_utterance_after_false_ack_matches_no_quick(quick, after, second, expected):
    # 30 초 창이 「안녕하세요」 (무시) 로 본 말에 짧은 창이 「네」 를 먼저 냈어도, 다음 말 처리는 빠른 응답이 없을 때와 같다
    d = _Decoder(['안녕하세요', second], quick)
    clock = [100.]
    with LoopThread() as loop:
        r, heard, played = _false_ack_runner(loop, d, clock)
        r.feed(b'first')
        assert played == ([b'wake'] if quick else []) and heard == []
        assert r.flow.until is None and r.echo_until == 0.0, '헛 「네」 는 깨운 창 · 메아리 구간을 남기지 않는다'
        clock[0] += after
        r.feed(b'second')
        if r.worker:
            r.worker.join(2)
    assert heard == expected


@pytest.mark.parametrize('second, expected, window', [
    ('네, 말씀하세요.', [], True),                     # 자기 「네」 메아리만: 명령 아님 · 창은 그대로
    ('네 말씀하세요 앞으로 가', ['앞으로가'], False),     # 메아리에 붙은 명령: 메아리를 떼고 명령
    ('앞으로 가', ['앞으로 가'], False),                # 메아리 구간 안 명령 (팀장 12/07 03:34 「무조건 행동」)
])
def test_real_quick_ack_still_guards_its_echo(second, expected, window):
    # 깨움으로 본 「네」 는 메아리 구간 그대로 두되, 깨운 창 안 말은 메아리를 떼고 명령으로 듣는다 (자기 소리만은 명령 아님)
    d = _Decoder(['헤이 풋홀드', second], None)
    clock = [100.]
    with LoopThread() as loop:
        r, heard, played = _false_ack_runner(loop, d, clock)
        r.feed(b'first')
        assert played == [b'wake'] and r.echo_until == 100.6 and r.flow.until is not None
        clock[0] += .3
        r.feed(b'second')
        if r.worker:
            r.worker.join(2)
    assert heard == expected and (r.flow.until is not None) == window


class _HookDecoder(_Decoder):
    """30 초 판정 도중 hook 을 부른다 (그사이 다른 알림이 끝나는 순서 재현)."""
    def __init__(self, texts, quick, hook):
        super().__init__(texts, quick)
        self.hook = hook

    def __call__(self, audio):
        self.hook()
        return next(self.texts)


@pytest.mark.parametrize('quick', [None])  # 빠른 창 (Local.quick) 은 wake-1203 에서 뺌 (판정 20 초 창 · 마이크 실 시간을 늘리지 않게)
def test_false_ack_keeps_other_cue_echo(quick):
    cue_last = True
    # Codex 7 차: 헛 「네」 를 무효로 할 때 그 「네」 구간만 되돌린다. 다른 알림의 메아리 보호는 빠른 응답 유무와 관계없이 남는다
    clock = [100.]
    box = {}

    def hook():   # 30 초 판정 동안 독립 알림이 끝난다 (판정 시작이 한 번뿐일 때만)
        if cue_last and not box.get('done'):
            box['done'] = True
            clock[0] = 100.5
            box['r']._play(b'cue')
    d = _HookDecoder(['안녕하세요', '헤이 풋홀드 앞으로'], quick, hook)
    with LoopThread() as loop:
        r, heard, played = _false_ack_runner(loop, d, clock)
        box['r'] = r
        if not cue_last:          # 알림이 먼저 끝나고, 그 보호 안에서 헛 「네」 가 난다
            r._play(b'cue')
            clock[0] = 100.1
        r.feed(b'first')
        cue_end = 100.5 if cue_last else 100.0
        assert abs(r.echo_until - (cue_end + .6)) < 1e-9, '알림 보호가 남는다'
        clock[0] = cue_end + .3   # 알림 끝 0.3 초 뒤 이름 붙인 명령
        r.feed(b'second')
        if r.worker:
            r.worker.join(2)
    assert heard == [] and b'cue' in played




@pytest.mark.parametrize('quick', [None])  # 빠른 창 (Local.quick) 은 wake-1203 에서 뺌 (판정 20 초 창 · 마이크 실 시간을 늘리지 않게)
def test_false_ack_keeps_cue_echo_on_speaker_thread(quick):
    # 실기 스피커 실: 헛 「네」 가 나는 동안 30 초 판정 중에 독립 알림이 줄 뒤에 서서 끝난 뒤 무시 판정 → 알림 보호는 남는다
    from types import SimpleNamespace
    gate, both = threading.Event(), threading.Event()
    clock = [100.]
    ends = []
    want = 2 if quick else 1

    def play(pcm):
        gate.wait(2)
        clock[0] += .1
        ends.append((pcm, clock[0]))
    box = {}

    def hook():   # 판정 도중: 알림을 줄에 넣고 소리를 풀어 둘 다 끝날 때까지 기다린다
        box['r']._play(b'cue', done=lambda ok: len(ends) >= want and both.set())
        gate.set()
        assert both.wait(2)
    d = _HookDecoder(['안녕하세요'], quick, hook)
    with LoopThread() as loop:
        io = SimpleNamespace(play=play, close=lambda: None, chunks=lambda: iter([b'a']))
        flow = Flow(d, NAMES, now=lambda: clock[0])
        r = box['r'] = Runner(io, flow, lambda _: None, SimpleNamespace(execute=None), loop, now=lambda: clock[0], speaker_thread=True)
        r.segmenter = SimpleNamespace(speaking=False, feed=lambda _: [bytes(1920)])
        r.replies = SimpleNamespace(pcm=lambda *names, **kwargs: names[0].encode())
        r._mark_now = lambda: (1,)
        r._watch = lambda **kwargs: None
        r.feed(b'first')
        r.speaker.close()
    assert [p for p, _ in ends] == ([b'wake', b'cue'] if quick else [b'cue'])
    assert abs(r.echo_until - (dict(ends)[b'cue'] + .6)) < 1e-9, '알림 보호가 지워졌다'


@pytest.mark.parametrize('preload', [None, '0', '1'])
def test_attach_preloads_the_whisper_model_only_when_asked(h, monkeypatch, preload):
    # 18:07 (WAKE-LATENCY.md): 첫 Whisper 재판독이 모델 로딩까지 2.2 ~ 2.5 s. FOOTHOLD_VOICE_WHISPER_PRELOAD=1 일 때만
    # 켤 때 fh-voice-warm 실이 Local.load() 로 올린다. 기본은 끔 (18:21 조정: Jetson 메모리 +480 MB 미확인)
    import threading
    from foothold_agent.voice import runner as R
    loaded = threading.Event()

    class FakeLocal:
        def __init__(self, *a, **k):
            self.thread, self.loads = None, 0

        def load(self):
            self.loads += 1
            loaded.set()

        def __call__(self, pcm):
            return ''

    monkeypatch.setattr(R, 'Local', FakeLocal)
    monkeypatch.setattr(R, 'make_io', lambda env, report: sound.Recorded([]))
    env = {'FOOTHOLD_VOICE_NAME': '풋홀드', 'FOOTHOLD_VOICE_IO': 'spool', 'FOOTHOLD_VOICE_STT': 'whisper'}
    if preload is not None:
        env['FOOTHOLD_VOICE_WHISPER_PRELOAD'] = preload
    with LoopThread() as loop:
        r = R.attach(h.hub, env, token='t', ws_url='ws://127.0.0.1:8871/api/v1/agent/ws', loop=loop)
        try:
            if preload == '1':
                assert loaded.wait(2) and r.flow.local.loads == 1
            else:
                assert not loaded.wait(0.5) and r.flow.local.loads == 0
        finally:
            r.close()

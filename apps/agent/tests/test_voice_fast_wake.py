"""깨움 1 초 안 (팀장 12/07 03:34 「헤이 풋홀드 부르면 1 초 안에 대답 · 다음 명령에 무조건 행동」).

말 도중 미리 보기 (Segmenter.peek_s · Flow.step peek) · 빠른 / 정확 받아쓰기 (Dual) · 대답 앞 조용함 떼기 ·
빠른 글로 명령을 못 고르면 서버 받아쓰기로 한 번 더 (Runner.handle) · SenseVoice 고침 (sense_fix · 프톨린).
"""
import hashlib
from types import SimpleNamespace

import pytest

from foothold_agent.voice import runner as R, sound
from foothold_agent.voice.runner import Runner
from foothold_agent.voice.wake import Flow, Segmenter, match, strip_ack
from test_voice_wake import Clock, LoopThread, quiet, tone

NAMES = ['풋홀드']


def feed_all(seg, pcm):
    """0.1 s 조각으로 넣고 (미리 본 조각 · 끝난 말) 을 넣은 차례대로."""
    events = []
    for i in range(0, len(pcm), 3200):
        for u in seg.feed(pcm[i:i + 3200]):
            events.append(('utterance', u))
        peek = seg.take_peek()
        if peek is not None:
            events.append(('peek', peek))
    return events


def test_segmenter_peeks_once_before_the_end_of_speech():
    seg = Segmenter(peek_s=0.21)
    events = feed_all(seg, quiet(1) + tone(0.8) + quiet(1))
    assert [k for k, _ in events] == ['peek', 'utterance'], '조용함 0.21 s 에 한 번 미리 보고, 0.45 s 에 말이 끝난다'
    assert abs(len(events[0][1]) - len(events[1][1])) <= 2 * 480 * 2


def test_segmenter_without_peek_is_unchanged():
    seg = Segmenter()
    assert [k for k, _ in feed_all(seg, quiet(1) + tone(0.8) + quiet(1))] == ['utterance']


def test_segmenter_reset_drops_the_peek_and_the_rest():
    seg = Segmenter(peek_s=0.21)
    seg.feed(quiet(1) + tone(0.8) + quiet(0.25))
    assert seg.peek is not None
    seg.reset()
    assert seg.take_peek() is None and seg.feed(quiet(1)) == []


@pytest.mark.parametrize('text, kind', [
    ('헤이 풋홀드.', 'wake'),          # 이름 뒤 아무것도 없음: 바로 깨움
    ('헤이 풋홀드 앞으로', 'pending'),  # 한숨 명령은 말이 끝날 때 보통 판정
    ('헤이', 'pending'), ('안녕하세요', 'pending'), ('헤이 풋홀드 멈춰', 'pending'),
])
def test_flow_peek_only_wakes(text, kind):
    clock = Clock()
    flow = Flow(lambda pcm: text, NAMES, now=clock)
    assert flow.step(b'x', peek=True)[0] == kind
    assert (flow.until is not None) == (kind == 'wake')


def test_flow_peek_does_nothing_inside_the_wake_window():
    flow = Flow(lambda pcm: '헤이 풋홀드', NAMES, now=Clock())
    flow.until = 5.0
    assert flow.step(b'x', peek=True) == ('pending', None) and flow.until == 5.0


class Stt:
    def __init__(self, text, error=None):
        self.text, self.error, self.calls = text, error, 0

    def __call__(self, pcm):
        self.calls += 1
        if self.error:
            raise self.error
        return self.text


def test_dual_uses_the_fast_text_when_it_decides():
    fast, full = Stt('데이프톨린!'), Stt('헤이 풋홀드.')
    flow = Flow(R.Dual(fast, full), R.sense_names(NAMES), now=Clock())
    assert flow.step(b'x') == ('wake', None) and full.calls == 0


def test_dual_falls_back_to_whisper_when_the_fast_text_decides_nothing():
    fast, full = Stt('해구.'), Stt('헤이 풋홀드.')
    flow = Flow(R.Dual(fast, full), R.sense_names(NAMES), now=Clock())
    assert flow.step(b'x') == ('wake', None) and fast.calls == 1 and full.calls == 1


def test_dual_stop_only_checks_whisper_too():
    # 정지만 듣는 동안 빠른 글이 정지를 못 알아들어도 예전 길 (Whisper) 이 잡는다 (정지 놓침을 늘리지 않음)
    flow = Flow(R.Dual(Stt('먼저.'), Stt('멈춰')), NAMES, now=Clock())
    assert flow.stop_heard(b'x') == (True, '멈춰')
    flow = Flow(R.Dual(Stt('멈춰'), Stt('x', RuntimeError())), NAMES, now=Clock())
    assert flow.stop_heard(b'x') == (True, '멈춰')


def test_dual_switches_to_whisper_for_good_when_sensevoice_fails():
    fast, full = Stt('', RuntimeError('onnx')), Stt('헤이 풋홀드.')
    dual = R.Dual(fast, full)
    assert dual(b'x') == '헤이 풋홀드.' and not dual.trusted
    dual(b'x')
    assert fast.calls == 1 and full.calls == 2


def test_sense_model_sha_must_match_the_bundle_lock(tmp_path):
    (tmp_path / 'model.int8.onnx').write_bytes(b'not the model')
    assert not R.sense_model_ok(str(tmp_path))
    assert not R.sense_model_ok(str(tmp_path / 'missing'))
    assert hashlib.sha256(b'').hexdigest() != R.SENSE_MODEL_SHA256


def test_lock_and_runner_agree_on_the_sense_model_sha():
    import json
    from pathlib import Path
    lock = json.loads((Path(__file__).parents[1] / 'installer/jetson-wheels.lock.json').read_text())
    shas = [m['sha256'] for m in lock['models'] if m['path'].endswith('model.int8.onnx')]
    assert shas == [R.SENSE_MODEL_SHA256]
    assert {w['name'] for w in lock['wheels']} >= {'sherpa-onnx', 'sherpa-onnx-core'}


@pytest.mark.parametrize('text, woke', [
    ('데이프톨린!', True), ('헤이프톨드.', True), ('테이프톨드.', True),   # SenseVoice 가 적은 「헤이 풋홀드」 (A24 사람 · TTS)
    ('테이프 좀 줘', False), ('데이트 할래', False), ('헤이 톨게이트', False), ('안녕 하 세요.', False), ('해구.', False),
])
def test_sense_aliases_wake_without_new_false_wakes(text, woke):
    hit = match(text, R.sense_names(NAMES), greeting=True)
    assert (hit is not None and len(hit[1]) < 2) == woke, hit


@pytest.mark.parametrize('text, fixed', [
    ('멍쳐.', '멈춰'), ('정시.', '정지'), ('아으로.', '앞으로'), ('정시 출발해 주세요', '정시 출발해 주세요'), ('데이프톨린!', '데이프톨린!'),
])
def test_sense_fix_only_short_whole_commands(text, fixed):
    assert R.sense_fix(text) == fixed


@pytest.mark.parametrize('text, rest', [
    ('네, 말씀하세요.', None), ('말씀하세요', None), ('네 말씀 하세요 앞으로 가', '앞으로가'), ('앞으로 가', '앞으로 가'), ('안녕하세요.', '안녕하세요.'),
])
def test_strip_ack(text, rest):
    assert strip_ack(text) == rest


def test_trim_lead_keeps_the_voice_and_20ms():
    pcm = quiet(0.25) + tone(0.3)
    out = sound.trim_lead(pcm)
    assert out.endswith(tone(0.3)) and 0 < len(out) - len(tone(0.3)) <= int(0.02 * 16000) * 2
    assert sound.trim_lead(quiet(0.1)) == quiet(0.1)


def runner_with(local, texts_relay, clock):
    played = []
    io = SimpleNamespace(play=played.append, close=lambda: None, chunks=lambda: iter([]))
    flow = Flow(local, R.sense_names(NAMES), now=lambda: clock[0])
    return io, flow, played


def test_runner_answers_on_the_peek_without_waiting_for_the_end_of_speech():
    clock = [100.]
    fast = Stt('데이프톨린!')
    with LoopThread() as loop:
        io, flow, played = runner_with(R.Dual(fast, Stt('x')), None, clock)
        r = Runner(io, flow, lambda _: None, SimpleNamespace(execute=None), loop, now=lambda: clock[0])
        r._mark_now = lambda: (1,)
        r._watch = lambda **kwargs: None
        r.replies = SimpleNamespace(pcm=lambda *names, **kwargs: quiet(0.25) + tone(0.2))
        assert r.segmenter.peek_frames
        pcm = quiet(1.2) + tone(0.8) + quiet(0.25)
        for i in range(0, len(pcm), 3200):
            clock[0] += 0.1
            r.feed(pcm[i:i + 3200])
            if played:
                break
    assert played and played[0] == sound.trim_lead(quiet(0.25) + tone(0.2)), '「네」 는 앞 조용함 없이'
    assert [k for k, _ in r.log] == ['wake'] and flow.until is not None
    assert not r.segmenter.speaking, '깨운 말은 다 들은 것으로 (끝 조용함을 더 기다리지 않음)'


def test_whisper_only_runner_does_not_peek():
    clock = [100.]
    with LoopThread() as loop:
        io, flow, played = runner_with(Stt('헤이 풋홀드'), None, clock)
        r = Runner(io, flow, lambda _: None, SimpleNamespace(execute=None), loop, now=lambda: clock[0])
    assert r.segmenter.peek_frames is None


def test_unknown_fast_text_is_asked_again_with_the_sound():
    # 빠른 글 (「안녕 하 세요」 · 고치지 못한 꼴) 로 서버가 명령을 못 고르면 소리로 한 번 더 (서버 받아쓰기) 묻는다
    calls = []

    def relay(wav, heard=None):
        calls.append(heard)
        return {'transcript': heard or '앞으로 가', 'command': None if heard else 'forward'}

    async def execute(result, **kw):
        calls.append(result['command'])
        return 'sent'
    clock = [100.]
    with LoopThread() as loop:
        io, flow, played = runner_with(R.Dual(Stt('아트로'), Stt('x')), None, clock)
        r = Runner(io, flow, relay, SimpleNamespace(execute=execute, audit=lambda *a, **k: None), loop, now=lambda: clock[0])
        r.handle(tone(0.5), heard='아트로')
    assert calls == ['아트로', None, 'forward']


def test_fast_text_that_names_a_command_is_not_asked_again():
    calls = []

    def relay(wav, heard=None):
        calls.append(heard)
        return {'transcript': heard, 'command': 'forward'}

    async def execute(result, **kw):
        return 'sent'
    clock = [100.]
    with LoopThread() as loop:
        io, flow, played = runner_with(R.Dual(Stt('앞으로'), Stt('x')), None, clock)
        r = Runner(io, flow, relay, SimpleNamespace(execute=execute), loop, now=lambda: clock[0])
        r.handle(tone(0.5), heard='앞으로')
    assert calls == ['앞으로']


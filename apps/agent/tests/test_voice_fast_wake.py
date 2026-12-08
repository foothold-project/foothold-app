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
    # 12/08 회색 구간: 빠른 글 「에이프플」 (0.56) 은 Whisper 를 기다리지 않고 대답부터, 확인은 confirm 에서 Whisper 로
    fast, full = Stt('에이프플.'), Stt('헤이 풋홀드.')
    flow = Flow(R.Dual(fast, full), R.sense_names(NAMES), now=Clock())
    assert flow.step(b'x') == ('wake', None) and fast.calls == 1 and full.calls == 0 and flow.until is not None
    pending = flow.gray
    assert pending is not None and flow.confirm(pending)[0] == 'wake' and full.calls == 1
    flow.step(b'y')   # 다음 말의 step 은 앞 회색 깨움을 남기지 않는다 (Codex 12/08 막음 4)
    assert flow.gray is None or flow.gray[0] == b'y'


@pytest.mark.parametrize('fast_text, whisper, kind', [
    ('에이프플.', '헤이 풋홀드.', 'wake'),              # 12/08 실기 빠른 글 0.53 · 0.57 꼴
    ('에이프플 앞으로', '헤이 풋홀드 앞으로', 'command'),  # 한 호흡 명령: 대답 뒤 그 명령 그대로
    ('에이프플.', '헤이 포톨트 멈춰', 'stop'),
    ('헤이 톨게이트', '헤이 톨게이트', 'ignore'),         # 회색 (0.63) 이지만 Whisper 가 아님: 대답 뒤 창만 닫음
    ('테이프 좀 줘', '테이프 좀 줘', 'ignore'),
])
def test_gray_wake_answers_first_and_whisper_confirms(fast_text, whisper, kind):
    fast, full = Stt(fast_text), Stt(whisper)
    flow = Flow(R.Dual(fast, full), R.sense_names(NAMES), now=Clock())
    assert flow.step(b'x') == ('wake', None) and full.calls == 0
    until = flow.until
    assert flow.confirm(flow.gray)[0] == kind and full.calls == 1
    assert flow.until == until   # confirm 은 Flow 를 바꾸지 않는다 (Runner 가 잠금 안에서 씀)


@pytest.mark.parametrize('fast_text', ['일구.', '오늘 오후에 사람들이 많이 지나가는데', '앞으로', '해구.', '안녕 하 세요.', '네, 말씀하세요.',
                                       '엎드려.', '인사해', '일어서', '데이트 할래'])
def test_below_gray_never_wakes_even_if_whisper_says_the_name(fast_text):
    # 회색 구간 아래 (깨움 말 없는 녹음의 빠른 글 최대 0.42 · 실기 0.38 · 명령 말 「엎드려」 0.47): 대답 없음 · Whisper 가 「헤이 풋홀드」 라 해도 안 깸
    from foothold_agent.voice.wake import WAKE_GRAY, near_wake
    assert near_wake(fast_text, '풋홀드') < WAKE_GRAY
    flow = Flow(R.Dual(Stt(fast_text), Stt('헤이 풋홀드.')), R.sense_names(NAMES), now=Clock())
    assert flow.step(b'x') == ('ignore', None) and flow.until is None and flow.gray is None


def test_without_whisper_there_is_no_gray_answer():
    flow = Flow(lambda pcm: '헤이 톨게이트', R.sense_names(NAMES), now=Clock())
    assert flow.step(b'x') == ('ignore', None) and flow.gray is None


@pytest.mark.parametrize('fast_text', ['내 투표.', '해구.', '일구.', '오늘 오후에 사람들이 많이 지나가는데'])
def test_whisper_alone_cannot_wake_when_the_fast_text_is_far_from_the_name(fast_text):
    # false-ack-1-dds (12/03 Codex 반례): SenseVoice 「내 투표」 를 Whisper 가 안내 글 그대로 「헤이 풋홀드.」 로 적어 헛깨움
    for whisper in ('헤이 풋홀드.', '헤이 풋홀드 앞으로'):
        flow = Flow(R.Dual(Stt(fast_text), Stt(whisper)), R.sense_names(NAMES), now=Clock())
        assert flow.step(b'x') == ('ignore', None) and flow.until is None and flow.last is None
    flow = Flow(R.Dual(Stt(fast_text), Stt('멈춰')), R.sense_names(NAMES), now=Clock())
    assert flow.step(b'x') == ('stop', b'x')   # 정지는 Whisper 만 들어도 그대로


def test_near_wake_separates_garbled_names_from_other_speech():
    from foothold_agent.voice.wake import WHISPER_WAKE_NEAR, near_wake
    for garbled in ('에이프플.', '이 포톨트 앞에 사람이', '데이프톨린!', '헤이 풋홀드'):
        assert near_wake(garbled, '풋홀드') >= WHISPER_WAKE_NEAR, garbled
    for other in ('내 투표.', '그.', '일구.', '제국.', '안녕 하 세요.', '앞으로', '', '오늘 오후에 사람들이'):
        assert near_wake(other, '풋홀드') < WHISPER_WAKE_NEAR, other


class Shifted(Stt):
    """SenseVoice 처럼 again (시작 위치만 바꾼 다시 받아쓰기) 이 있는 빠른 받아쓰기."""
    def __init__(self, text, again):
        super().__init__(text)
        self.texts, self.again_calls = again, 0

    def again(self, pcm):
        self.again_calls += 1
        return list(self.texts)


def test_peek_tries_the_shifted_fast_text_before_giving_up():
    # 12/07 격리: 조각 경계에 따라 SenseVoice 가 「에이프플」 로 적어 미리 보기를 놓치고 Whisper 되묻기로 2 ~ 4 s
    fast, full = Shifted('에이프플.', ['에이프플.', '데이프톨린.']), Stt('헤이 풋홀드.')
    flow = Flow(R.Dual(fast, full), R.sense_names(NAMES), now=Clock())
    assert flow.step(b'x', peek=True) == ('wake', None)
    assert fast.again_calls == 1 and full.calls == 0 and flow.last['heard'] == '데이프톨린.'


def test_peek_does_not_shift_when_the_fast_text_already_wakes_or_never_wakes():
    fast = Shifted('데이프톨린!', ['x'])
    assert Flow(R.Dual(fast, Stt('')), R.sense_names(NAMES), now=Clock()).step(b'x', peek=True)[0] == 'wake'
    assert fast.again_calls == 0
    fast, full = Shifted('안녕하세요', ['안녕 하세요', '안녕하 세요']), Stt('헤이 풋홀드.')
    flow = Flow(R.Dual(fast, full), R.sense_names(NAMES), now=Clock())
    assert flow.step(b'x', peek=True) == ('pending', None) and flow.until is None and full.calls == 0


def test_end_of_speech_tries_the_shifted_fast_text_before_whisper():
    fast, full = Shifted('에이프플 앞으로', ['데이프톨린 앞으로']), Stt('헤이 풋홀드 앞으로')
    flow = Flow(R.Dual(fast, full), R.sense_names(NAMES), now=Clock())
    assert flow.step(b'x') == ('command', b'x') and full.calls == 0
    fast, full = Shifted('해구.', ['해구', '해 구']), Stt('해구.')
    flow = Flow(R.Dual(fast, full), R.sense_names(NAMES), now=Clock())
    assert flow.step(b'x') == ('ignore', None) and fast.again_calls == 1 and full.calls == 1  # 그래도 안 서면 Whisper


def test_dual_again_failure_switches_to_whisper_only():
    class Broken(Stt):
        def again(self, pcm):
            raise RuntimeError('onnx')
    dual = R.Dual(Broken('에이프플'), Stt('헤이 풋홀드.'))
    assert dual.again(b'x') == [] and dual.fast is None and dual.again(b'x') == []
    assert R.Dual(Stt('a'), Stt('b')).again(b'x') == []   # again 없는 빠른 받아쓰기: 다시 받아쓰기 없음


def test_dual_stop_only_checks_whisper_too():
    # 정지만 듣는 동안 빠른 글이 정지를 못 알아들어도 예전 길 (Whisper) 이 잡는다 (정지 놓침을 늘리지 않음)
    flow = Flow(R.Dual(Stt('먼저.'), Stt('멈춰')), NAMES, now=Clock())
    assert flow.stop_heard(b'x') == (True, '멈춰')
    flow = Flow(R.Dual(Stt('멈춰'), Stt('x', RuntimeError())), NAMES, now=Clock())
    assert flow.stop_heard(b'x') == (True, '멈춰')


def test_stop_only_long_speech_skips_shifted_again_only_when_mic_is_behind():
    # Go2 X 12/07 21:0x: 안내 중 긴 말 하나의 정지 판정이 14 ~ 27 s (backlog 10 s). 마이크 줄이 1 s 넘게 밀린 긴 말만 빠른 글 한 번.
    # 밀리지 않았으면 r3 처럼 시작 위치를 바꿔 한 번 더 (Codex VERIFY-2101-R3: 3.02 · 4.0 s 에서 그것에만 보이는 「멈춰」).
    from foothold_agent.voice.wake import STOP_AGAIN_MAX_S, STOP_AGAIN_BACKLOG_S, RATE
    fast = Shifted('먼저.', ['멈춰', '멈춰'])
    flow = Flow(R.Dual(fast, Stt('x')), NAMES, now=Clock())
    long = b'xx' * int(RATE * (STOP_AGAIN_MAX_S + 1))
    assert flow.stop_heard(long) == (True, '멈춰') and fast.again_calls == 1          # 밀림 정보 없음: r3 그대로
    lag = [0.0]
    flow.backlog = lambda: lag[0]
    assert flow.stop_heard(long) == (True, '멈춰') and fast.again_calls == 2          # 밀리지 않음
    lag[0] = STOP_AGAIN_BACKLOG_S + 0.1
    assert flow.stop_heard(long) == (False, '먼저.') and fast.again_calls == 2        # 밀림: 빠른 글 한 번 (남는 위험)
    assert flow.stop_heard(b'xx' * int(RATE * 1.0)) == (True, '멈춰') and fast.again_calls == 3   # 짧은 말은 밀려도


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



@pytest.mark.parametrize('text', ['지금 바로 멈춰 주세요.', '내 말이 들리면 지금 바로 움직임을 멈춰 주세요.', '앞으로 가지 말고 정지',
                                  '거기서 스톱', 'please stop now', '멈춰', '정지'])
def test_a_stop_word_anywhere_wins(text):
    # 팀장 12/07 08:56: 긴 말 끝의 「멈춰 주세요」 를 정지만 듣는 동안 놓침 (wake_long_stop-1 · wake_over_cap_stop-1)
    from foothold_agent.voice.wake import stop_said
    assert stop_said(text, NAMES)
    flow = Flow(lambda pcm: text, NAMES, now=Clock())
    assert flow.stop_heard(b'x') == (True, text) and flow.step(b'x') == ('stop', b'x')


@pytest.mark.parametrize('text', ['앞으로', '헤이 풋홀드 더 이상 앞으로 가지 말고', '조종을 종료하겠습니다'])
def test_speech_without_a_stop_word_does_not_stop(text):
    from foothold_agent.voice.wake import stop_said
    assert not stop_said(text, NAMES)


@pytest.mark.parametrize('text', ['정지 잠금을 해제했습니다.', '정지하였습니다'])
def test_robot_stop_words_stop_unless_the_robot_just_said_exactly_that(text):
    # Codex 12/07 10:06: 정지 낱말이 있으면 버리지 않는다. 지금 낸 안내음과 글이 똑같을 때만 메아리
    clock = Clock()
    flow = Flow(lambda pcm: text, NAMES, now=clock)
    assert flow.stop_heard(b'x' * 32000) == (True, text)
    flow.robot_said(text, 2.0)
    assert flow.stop_heard(b'x' * 32000) == (False, text)
    assert flow.stop_heard(b'x' * 32000 * 3)[0], '낸 말보다 길면 사람 말이 붙은 것: 정지'
    clock.t += 4.0
    assert flow.stop_heard(b'x' * 32000)[0], '낸 말 길이 + 꼬리가 지나면 메아리로 보지 않는다'


@pytest.mark.parametrize('heard, said', [('정지 잠금을 해제했습니다.', '정지 잠금을 해제했습니다.'),
                                         ('네 말씀하세요 정지하였습니다', '정지하였습니다')])
def test_robot_cue_echo_right_after_wake_is_not_sent_to_the_server(heard, said):
    # Codex 12/07 09:16: 깨운 직후 unlatched.wav · cue-stop.wav 메아리가 명령으로 서버에 가서 「정지」 로 읽혀 STOP 을 걸었다
    flow = Flow(R.Dual(Stt(heard), Stt(heard)), R.sense_names(NAMES), now=Clock())
    flow.robot_said(said, 2.0)
    flow.until = flow.now() + 6.0
    assert flow.step(b'x' * 32000) == ('echo', None)
    assert flow.until is not None, '메아리를 버려도 깨운 창은 그대로 (다음 명령을 듣는다)'


@pytest.mark.parametrize('heard', ['정지하였습니다 멈춰', '정지', '멈춰'])
def test_a_stop_word_not_like_the_robot_cue_stops_right_after_wake(heard):
    # 글이 낸 안내음과 비슷하지 않으면 (사람 말) 정지 (Codex 12/07 10:06 · 헛 STOP 이 덜 위험)
    flow = Flow(R.Dual(Stt(heard), Stt(heard)), R.sense_names(NAMES), now=Clock())
    flow.robot_said('정지 잠금을 해제했습니다.', 2.0)
    flow.until = flow.now() + 6.0
    assert flow.step(b'x' * 32000) == ('stop', b'x' * 32000)


def test_segmenter_tail_is_the_end_of_the_current_speech():
    seg = Segmenter()
    assert seg.tail(2.0) is None
    seg.feed(quiet(1) + tone(3.0))
    assert seg.speaking and abs(len(seg.tail(2.0)) - 2 * 16000 * 2) <= 480 * 2


@pytest.mark.parametrize('fast_text, said, stops', [('앞으로 가다가 멈춰', None, True),
                                                    ('정지 잠금을', '정지 잠금을 해제했습니다.', False),
                                                    ('앞으로 가', None, False)])
def test_runner_stops_in_the_middle_of_a_long_speech(fast_text, said, stops):
    # Codex 12/07 10:06: 긴 말 끝 「멈춰」 가 말 끝 · 받아쓰기 끝을 기다려 23 ~ 28 s 늦게 잠김. 말 도중 정지 낱말이면 바로
    clock = [100.]
    with LoopThread() as loop:
        io, flow, played = runner_with(R.Dual(Stt(fast_text), Stt('x')), None, clock)
        r = Runner(io, flow, lambda _: None, SimpleNamespace(execute=None), loop, now=lambda: clock[0])
        r._mark_now = lambda: (1,)
        r._watch = lambda **kwargs: None
        stopped = []
        r._stop_now = lambda heard: stopped.append((clock[0], heard))
        if said:
            flow.robot_said(said, 5.0)
        pcm = quiet(1.2) + tone(4.0)
        for i in range(0, len(pcm), 3200):
            clock[0] += 0.1
            r.feed(pcm[i:i + 3200])
    if stops:
        assert stopped and stopped[0][0] <= 100. + 1.2 + 1.2, '말 1 s 남짓에서 (말 끝을 기다리지 않고)'
        assert len(stopped) == 1 or stopped[1][0] - stopped[0][0] >= 1.0, '정지 뒤 듣던 말은 버리고 새로 듣는다'
    else:
        assert not stopped


def test_a_garbled_echo_of_a_stop_word_cue_is_dropped_only_inside_its_window():
    # 조정 12/07 11:16: 정지 낱말이 든 안내음은 재생 + 꼬리 안에서 글이 비슷하면 (ECHO_SIM) 메아리. 꼬리 뒤에는 정지
    from foothold_agent.voice.wake import ECHO_SIM, echo_score
    clock = Clock()
    flow = Flow(lambda pcm: '정지 참금 해제했습니다.', NAMES, now=clock)
    flow.robot_said('정지 잠금을 해제했습니다.', 1.74)
    assert echo_score('정지 참금 해제했습니다.', '정지 잠금을 해제했습니다.') >= ECHO_SIM
    assert flow.stop_heard(b'x' * 32000 * 2) == (False, '정지 참금 해제했습니다.')
    assert flow.own_echo('정지 잠금을', partial=True) and not flow.own_echo('멈춰', partial=True)
    clock.t += 1.74 + 1.6
    assert flow.stop_heard(b'x' * 32000 * 2)[0], '꼬리가 지나면 정지 낱말은 언제나 정지'


def test_a_cue_without_a_stop_word_is_dropped_only_when_exactly_the_same():
    clock = Clock()
    flow = Flow(lambda pcm: 'x', NAMES, now=clock)
    flow.robot_said('조종을 종료하겠습니다.', 1.5)
    assert flow.own_echo('조종을 종료하겠습니다') and not flow.own_echo('조종을 종료 하겠슴니다 앞으로')


@pytest.mark.parametrize('whisper, window_open, handled', [
    ('헤이 풋홀드.', True, False), ('헤이 톨게이트', False, False), ('헤이 풋홀드 앞으로', False, True)])
def test_runner_gray_wake_plays_the_ack_before_whisper(whisper, window_open, handled):
    # 팀장 12/08: 회색 구간 깨움은 Whisper (실기 약 2.5 s) 를 기다리지 않고 「네」 부터. 아님이면 창만 닫고, 한 호흡 명령이면 그 명령.
    clock = [100.]
    order = []

    class Full(Stt):
        def __call__(self, pcm):
            order.append('whisper')
            return super().__call__(pcm)
    full = Full(whisper)
    with LoopThread() as loop:
        io, flow, played = runner_with(R.Dual(Stt('에이프플.'), full), None, clock)
        r = Runner(io, flow, lambda _: None, SimpleNamespace(execute=None), loop, now=lambda: clock[0])
        r._mark_now = lambda: (1,)
        r._watch = lambda **kwargs: None
        r.replies = SimpleNamespace(pcm=lambda *names, **kwargs: tone(0.2))
        r._play = lambda pcm, **kwargs: order.append('ack') or True
        handled_by = []
        r.handle = lambda *args, **kwargs: handled_by.append(args)
        pcm = quiet(1.2) + tone(0.8) + quiet(1.0)
        for i in range(0, len(pcm), 3200):
            clock[0] += 0.1
            r.feed(pcm[i:i + 3200])
            if full.calls:
                break
        import time as _t
        for _ in range(200):
            if r.gray_job is None:
                break
            _t.sleep(.01)
        if r.worker is not None:
            r.worker.join(2)
    assert order == ['ack', 'whisper']
    assert (flow.until is not None) == window_open
    assert bool(handled_by) == handled


@pytest.mark.parametrize('value, cpus', [
    (None, '0,1'), ('5,6', '0,1'), ('4', '0,1'), ('2', '0,1'), ('x', '0,1'),   # 12/08 Go2 X 덧붙임 5,6: 실시간 코어라 기본으로
    ('0', '0'), ('1', '1'), ('', '')])                                         # 실시간 밖 · 빈 값 (안 묶음) 은 그대로
def test_stt_thread_stays_off_real_time_cores(value, cpus):
    env = {} if value is None else {'FOOTHOLD_VOICE_STT_CPUS': value}
    assert R.stt_cpus(env) == cpus


def gray_runner(fast_texts, full):
    import threading as _th
    clock = [100.]
    texts = list(fast_texts)
    fast = SimpleNamespace(calls=0)

    def hear(pcm):
        fast.calls += 1
        return texts.pop(0) if len(texts) > 1 else texts[0]
    ctx = LoopThread()
    loop = ctx.__enter__()
    io, flow, played = runner_with(R.Dual(hear, full), None, clock)
    r = Runner(io, flow, lambda _: None, SimpleNamespace(execute=None), loop, now=lambda: clock[0])
    r._mark_now = lambda: (1,)
    r.cur_mark = (1,)
    r._watch = lambda **kwargs: None
    r.replies = SimpleNamespace(pcm=lambda *names, **kwargs: tone(0.2))
    r._play = lambda pcm, **kwargs: True
    r.handled, r.stopped = [], []
    r.handle = lambda *args, **kwargs: r.handled.append(args)
    r._stop_now = lambda heard: r.stopped.append(heard)
    r.wake_key = r._wake_key()
    return r, flow, ctx


def settle(r):
    import time as _t
    for _ in range(300):
        if (r.gray_job is None and (r.worker is None or not r.worker.is_alive())
                and not any(t.is_alive() for t in getattr(r, "late", []))):
            return
        _t.sleep(.01)


class Held(Stt):
    """Whisper 를 붙잡아 둔다 (풀 때까지 돌아오지 않음)."""
    def __init__(self, text):
        import threading as _th
        super().__init__(text)
        self.go = _th.Event()

    def __call__(self, pcm):
        self.calls += 1
        assert self.go.wait(5)
        return self.text


def test_gray_wake_of_a_cancelled_utterance_never_confirms_on_the_next_wake():
    # Codex 12/08 막음 4: 회색 말 처리 중 깨움 설정을 껐다 켬 → 그 말은 버림. 다음 정확한 「헤이 풋홀드」 가 옛 말을 Whisper 로
    # 확인해 「앞으로」 명령을 새 말 PCM 에 붙여 넘기던 길
    full = Stt('헤이 풋홀드 앞으로')
    r, flow, loop = gray_runner(['에이프플.', '헤이 풋홀드'], full)
    try:
        gen = [0]
        r.actor.voice_wake_gen = lambda: gen[0]
        r.wake_key = r._wake_key()
        real = flow.local

        class Toggle:
            full = real.full
            trusted = True
            def __call__(self, pcm):
                gen[0] += 1   # 받아쓰는 동안 앱에서 깨움 듣기를 껐다 켬
                flow.local = real
                return real(pcm)
        flow.local = Toggle()
        with r.lock:
            r._utterances([tone(0.5)], False, (1,), False)
            assert flow.gray is None and r.gray_job is None
            r.wake_key = r._wake_key()
            r._utterances([tone(0.5)], False, (1,), False)   # 새 정확한 깨움
        settle(r)
        assert full.calls == 0 and r.handled == [] and r.gray_job is None
    finally:
        loop.__exit__(None, None, None)


@pytest.mark.parametrize('whisper, commands', [('헤이 톨게이트', 0), ('헤이 풋홀드.', 1)])
def test_gray_wake_holds_the_next_command_until_whisper_and_drops_it_if_not_a_wake(whisper, commands):
    # Codex 12/08 막음 4: 아님이면 대답 뒤 어떤 명령도 실행하지 않는다. 맞으면 그동안 끝난 「앞으로 가」 를 명령으로
    full = Held(whisper)
    r, flow, loop = gray_runner(['에이프플.', '앞으로 가'], full)
    try:
        with r.lock:
            r._utterances([tone(0.5)], False, (1,), False)
            assert r.gray_job is not None
            r._utterances([tone(0.5)], False, (1,), False)   # Whisper 중 끝난 다음 말
            assert r.handled == [] and len(r.gray_job['held']) == 1
        full.go.set()
        settle(r)
        assert len(r.handled) == commands and r.stopped == []
    finally:
        loop.__exit__(None, None, None)


def test_voice_stop_is_immediate_while_whisper_confirms_a_gray_wake():
    # Codex 12/08 막음 5: Whisper (붙잡힘) 확인 중 「멈춰」 는 기다리지 않고 바로 정지, 그 뒤 확인 결과로 명령도 없다
    full = Held('헤이 풋홀드 앞으로')
    r, flow, loop = gray_runner(['에이프플.', '멈춰'], full)
    try:
        with r.lock:
            r._utterances([tone(0.5)], False, (1,), False)
            assert r.gray_job is not None
            r._utterances([tone(0.5)], False, (1,), False)
            assert r.stopped == ['멈춰'] and full.calls == 1 and not full.go.is_set()
        full.go.set()
        settle(r)
        assert r.stopped == ['멈춰'] and r.handled == []
    finally:
        loop.__exit__(None, None, None)


class HeldSeq(Held):
    """붙잡았다 풀면 차례대로 글을 돌려준다 (회색 확인, 그다음 쥔 말의 정지 확인)."""
    def __init__(self, texts):
        super().__init__(texts[0])
        self.texts = list(texts)

    def __call__(self, pcm):
        self.calls += 1
        assert self.go.wait(5)
        return self.texts.pop(0) if len(self.texts) > 1 else self.texts[0]


@pytest.mark.parametrize('confirm', ['헤이 톨게이트', '헤이 풋홀드.'])
def test_stop_missed_by_the_fast_text_during_gray_confirm_still_stops(confirm):
    # Codex 12/08 15:08 막음 5: 확인 중 빠른 글 「먼저」 · Whisper 「멈춰」 인 말이 확인 부정 뒤 버려졌다 (회색 아님이면 STOP 1 회)
    full = HeldSeq([confirm, '멈춰'])
    r, flow, loop = gray_runner(['에이프플.', '먼저.'], full)
    try:
        with r.lock:
            r._utterances([tone(0.5)], False, (1,), False)
            r._utterances([tone(0.5)], False, (1,), False)
            assert r.stopped == [] and len(r.gray_job['held']) == 1
        full.go.set()
        settle(r)
        assert r.stopped == ['멈춰'] and r.handled == []
    finally:
        loop.__exit__(None, None, None)


class Gated(Stt):
    """Whisper 부름마다 따로 붙잡는다 (n 번째 부름은 gates[n] 을 풀어야 돌아옴)."""
    def __init__(self, texts):
        import threading as _th
        super().__init__(texts[0])
        self.texts = list(texts)
        self.gates = [_th.Event() for _ in texts]
        self.entered = [_th.Event() for _ in texts]

    def __call__(self, pcm):
        i = min(self.calls, len(self.texts) - 1)
        self.calls += 1
        self.entered[i].set()
        assert self.gates[i].wait(5)
        return self.texts[i]


def test_rejected_gray_wake_window_never_delivers_a_command_while_held_stop_is_rechecked():
    # Codex 12/08 15:15 새 막음 (막음 1): 「헤이 톨게이트」 로 부정된 뒤 쥔 말의 STOP 재판독 동안 창이 열려 있어
    # 「앞으로 가」 가 Runner.handle 로 1 회 넘어갔다. 부정되면 그 창에서는 어떤 명령도 나가지 않는다
    full = Gated(['헤이 톨게이트', '먼저', '앞으로 가'])
    r, flow, loop = gray_runner(['에이프플.', '먼저.', '앞으로 가'], full)
    try:
        full.gates[2].set()
        with r.lock:
            r._utterances([tone(0.5)], False, (1,), False)
            assert r.gray_job is not None
            r._utterances([tone(0.5)], False, (1,), False)   # 쥔 말 (빠른 글 「먼저.」)
        full.gates[0].set()                                   # 깨움 부정
        assert full.entered[1].wait(2)                        # 쥔 말의 Whisper 정지 재판독이 붙잡힌 동안
        with r.lock:
            r._utterances([tone(0.5)], False, (1,), False)   # 「앞으로 가」
        full.gates[1].set()
        settle(r)
        assert r.handled == [] and r.stopped == [] and flow.until is None
    finally:
        for g in full.gates:
            g.set()
        loop.__exit__(None, None, None)


def _returns_within(fn, s):
    import threading as _th
    t = _th.Thread(target=fn, daemon=True)
    t.start()
    t.join(s)
    return not t.is_alive()


def test_busy_stop_only_never_waits_for_whisper():
    # Codex 12/08 15:15 막음 2: 정지만 듣는 길 (앞 명령이 도는 중) 에서 빠른 글 「먼저.」 · Whisper 「멈춰」 → 마이크 실이
    # Whisper 를 기다렸다. 판정은 빠른 글로 바로 돌아오고, Whisper 는 덤으로 늦게 한 번 정지
    full = Held('멈춰')
    r, flow, loop = gray_runner(['먼저.'], full)
    try:
        r._why = lambda tail=False: ('busy',)

        def feed():
            with r.lock:
                r._utterances([tone(0.5)], True, (1,), False)
        assert _returns_within(feed, 0.5), '마이크 실이 Whisper 를 기다림'
        assert r.stopped == []
        full.go.set()
        settle(r)
        assert r.stopped == ['멈춰'] and r.handled == []
    finally:
        full.go.set()
        loop.__exit__(None, None, None)


def test_gray_stop_check_never_falls_back_to_whisper_after_sensevoice_fails():
    # Codex 12/08 15:15 막음 2: 회색 확인 Whisper 를 붙잡은 동안 SenseVoice 가 예외 → Dual 이 Whisper 로 넘겨 정지 판정이
    # 확인 뒤 줄에 섰다. 빠른 판정은 Whisper 로 넘기지 않고 바로 돌아오며, 정지는 Whisper 가 풀리면 늦게라도 1 회
    full = Gated(['헤이 톨게이트', '멈춰'])
    r, flow, loop = gray_runner(['에이프플.'], full)
    try:
        with r.lock:
            r._utterances([tone(0.5)], False, (1,), False)
            assert r.gray_job is not None

        def boom(pcm):
            raise RuntimeError('sensevoice')
        flow.local.fast = boom

        def feed():
            with r.lock:
                r._utterances([tone(0.5)], False, (1,), False)
        assert _returns_within(feed, 0.5), '정지 판정이 회색 확인 Whisper 뒤에 섬'
        assert full.calls == 1
        full.gates[0].set()
        full.gates[1].set()
        settle(r)
        assert r.stopped == ['멈춰'] and r.handled == []
    finally:
        for g in full.gates:
            g.set()
        loop.__exit__(None, None, None)

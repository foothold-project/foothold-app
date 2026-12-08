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


@pytest.mark.parametrize('fast_text', ['에이프플.', '이 포톨트', '데이프톨린!', '데이 포톨트',
                                       # 18:07 본체 잡음 섞은 깨움 녹음의 SenseVoice 글 (WAKE-LATENCY.md)
                                       '데이프폴.', '데이퍼폴.', '에이프폴.', '데이프 폴'])   # 18:37: 데이프플 뺌 · 셋은 글 전체일 때만
def test_sound_alike_table_wakes_from_sensevoice_alone(fast_text):
    # Codex 12/08 15:25 · 팀장 12/06 16:32: SenseVoice 가 잘못 쓴 「헤이 풋홀드」 는 표로 바로 깨운다 (Whisper 0 회 · 대답이 1 초 안)
    fast, full = Stt(fast_text), Stt('헤이 풋홀드.')
    flow = Flow(R.Dual(fast, full), R.sense_names(NAMES), now=Clock())
    assert flow.step(b'x') == ('wake', None) and full.calls == 0 and flow.until is not None


@pytest.mark.parametrize('fast_text', ['헤이 톨게이트', '테이프 좀 줘', '엎드려.', '이 포토', '에이 플러스', '이 표를 출력해 주세요',
                                       '인사해', '일어서', '데이트 할래', '이 포톨트 앉아',
                                       # 18:07 새 표 글 (데이프폴 · 데이퍼폴 · 데이프플 · 에이프폴) 둘레의 보통 말
                                       '데이터 폴더 열어', '테이프 풀어', '에이프릴', '데이 플랜', '데이프폴 앉아', '에이프폴 앞으로 가',
                                       # 18:37 Codex 검증 (CODEX-VERIFY.md 18:25) 의 헛깨움 글 · 잡음 섞인 「데이프 플랜」 의 SenseVoice 글
                                       '데이프 폴더', '데이퍼 폴더', '에이프 폴더', '데이프 플랜', '데이퍼폴도.', '데이프플.', '데이프폴링.'])
def test_false_wakes_stay_asleep_without_a_gray_answer(fast_text):
    # 헛깨움 말은 표에 걸리지 않고 Whisper 도 같은 말이면 안 깸 (대답 없음)
    flow = Flow(R.Dual(Stt(fast_text), Stt(fast_text)), R.sense_names(NAMES), now=Clock())
    assert flow.step(b'x')[0] == 'ignore' and flow.until is None


def test_unknown_misheard_wake_is_asked_again_and_answered_after_whisper():
    # 표에 없는 못 알아들은 말만 Whisper 로 한 번 더 (대답은 Whisper 뒤)
    fast, full = Stt('이 포토'), Stt('헤이 풋홀드.')
    flow = Flow(R.Dual(fast, full), R.sense_names(NAMES), now=Clock())
    assert flow.step(b'x') == ('wake', None) and full.calls == 1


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
        if ((r.worker is None or not r.worker.is_alive())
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


def test_command_right_after_a_sound_alike_wake_runs_without_waiting_for_whisper():
    # Codex 12/08 15:25: 회색 깨움 대답 먼저 길은 걷어냄. 표 깨움 뒤 「앞으로 가」 는 Whisper 확인을 기다리지 않고 바로 명령
    full = Held('헤이 풋홀드.')
    r, flow, loop = gray_runner(['에이프플.', '앞으로 가'], full)
    try:
        with r.lock:
            r._utterances([tone(0.5)], False, (1,), False)
            # 18:37: 표 깨움 뒤 Whisper 는 정지만 뒤에서 본다 (_late_stop · 막힌 채여도 깨움 · 명령은 기다리지 않음)
            assert flow.until is not None and full.calls <= 1
            r._utterances([tone(0.5)], False, (1,), False)
        settle(r)
        assert len(r.handled) == 1 and full.calls <= 1
    finally:
        full.go.set()
        loop.__exit__(None, None, None)


def test_tail_stop_never_waits_for_whisper_after_sensevoice_fails():
    # Codex 12/08 15:25: SenseVoice 가 꺼진 뒤 메아리 꼬리 정지 판정이 Flow.hear → Whisper 로 동기 호출해 마이크가 멈췄다
    full = Held('멈춰')
    r, flow, loop = gray_runner(['먼저.'], full)
    try:
        def boom(pcm):
            raise RuntimeError('sensevoice')
        flow.local.fast = boom

        r._guarded = lambda seconds: True   # 로봇 말 뒤 창 안 (메아리 꼬리 판정이 도는 때)

        def tail():
            with r.lock:
                r._tail_stop(tone(3.0))
        assert _returns_within(tail, 0.5), '꼬리 정지 판정이 Whisper 를 기다림'
        assert full.calls == 0
    finally:
        full.go.set()
        loop.__exit__(None, None, None)


def test_wake_candidate_text_is_logged_short_and_only_near_the_name(caplog):
    # 12/08 15:38: 소리 비슷함 표를 실기에서 채우려고 깨움 후보 (점수 0.3 이상) 의 SenseVoice 글을 run.log 에 (40 자 상한)
    import logging
    cases = [('에이프플.', True), ('헤이 톨게이트', True), ('해구.', False),          # 0.25: 후보 아님
             ('오늘 오후에 사람들이 많이 지나가는데', False),                        # 0.39 지만 긴 일상 말: 글을 남기지 않음
             ('이 포토 ' + '가' * 60, False)]
    for text, logged in cases:
        caplog.clear()
        with caplog.at_level(logging.WARNING, logger='foothold.voice'):
            Flow(R.Dual(Stt(text), Stt(text)), R.sense_names(NAMES), now=Clock()).step(b'x')
        lines = [r.getMessage() for r in caplog.records if 'wake candidate' in r.getMessage()]
        assert bool(lines) == logged, (text, lines)
        for line in lines:
            shown = line.split('text=', 1)[1].rsplit(' score=', 1)[0]
            assert len(shown) <= 40 and line.endswith(tuple('0123456789'))
    caplog.clear()
    with caplog.at_level(logging.WARNING, logger='foothold.voice'):
        Flow(R.Dual(Stt('에이프플.'), Stt('x')), R.sense_names(NAMES), now=Clock()).step(b'x')
    assert any('text=에이프플. score=' in r.getMessage() for r in caplog.records)


def test_stop_during_a_whisper_check_runs_now_and_drops_the_late_command():
    # Codex 12/08 15:40 막음 1: 표 밖 「헤이 풋홀드 앞으로」 를 Whisper 로 판정하는 동안 뒤 STOP (빠른 글 「멈춰」) 이 0 회였고,
    # 풀리자 전진 → STOP 순이었다. Whisper 는 따로 실, 정지는 바로, 그 뒤 돌아온 이동 명령은 버린다 (정지 세대)
    full = Held('헤이 풋홀드 앞으로')
    r, flow, loop = gray_runner(['이 포토 앞으로', '멈춰'], full)
    r._stop_now = lambda heard: (setattr(r, 'stop_gen', r.stop_gen + 1), r.stopped.append(heard))
    try:
        def first():
            with r.lock:
                r._utterances([tone(0.5)], False, (1,), False)
        assert _returns_within(first, 0.5), '마이크 실이 Whisper 판정을 기다림'
        with r.lock:
            r._utterances([tone(0.5)], False, (1,), False)
        assert r.stopped == ['멈춰'] and r.handled == []
        full.go.set()
        settle(r)
        import time as _t
        for _ in range(100):
            if r.full_job is None:
                break
            _t.sleep(.01)
        settle(r)
        assert r.stopped == ['멈춰'] and r.handled == [] and flow.until is None
    finally:
        full.go.set()
        loop.__exit__(None, None, None)


def test_whisper_check_without_a_stop_still_runs_the_command():
    full = Held('헤이 풋홀드 앞으로')
    r, flow, loop = gray_runner(['이 포토 앞으로'], full)
    try:
        with r.lock:
            r._utterances([tone(0.5)], False, (1,), False)
        full.go.set()
        import time as _t
        for _ in range(200):
            if r.full_job is None and r.handled:
                break
            _t.sleep(.01)
        settle(r)
        assert len(r.handled) == 1 and r.stopped == []
    finally:
        full.go.set()
        loop.__exit__(None, None, None)


def test_command_waits_for_whisper_stop_check_of_a_later_held_utterance():
    # Codex 12/08 15:47 막음 1: 표 밖 「헤이 풋홀드 앞으로」 의 Whisper 판정 중 뒤 말을 SenseVoice 가 「먼저」 로 적음 (실제 「멈춰」).
    # 첫 Whisper 가 끝나자 전진이 먼저 나가고 쥔 말의 정지는 그 뒤였다. 쥔 말의 Whisper 정지 판독이 끝날 때까지 이동은 안 나가고, 정지면 버린다
    full = Gated(['헤이 풋홀드 앞으로', '멈춰'])
    r, flow, loop = gray_runner(['이 포토 앞으로', '먼저.'], full)
    r._stop_now = lambda heard: (setattr(r, 'stop_gen', r.stop_gen + 1), r.stopped.append(heard))
    try:
        with r.lock:
            r._utterances([tone(0.5)], False, (1,), False)
            r._utterances([tone(0.5)], False, (1,), False)
        assert r.full_job is not None and len(r.full_job['held']) == 1
        full.gates[0].set()
        assert full.entered[1].wait(2)   # 쥔 말의 정지 판독이 붙잡힌 동안
        import time as _t
        _t.sleep(.1)
        assert r.handled == [] and r.stopped == []
        full.gates[1].set()
        for _ in range(200):
            if r.full_job is None and r.stopped:
                break
            _t.sleep(.01)
        settle(r)
        assert r.stopped == ['멈춰'] and r.handled == []
    finally:
        for g in full.gates:
            g.set()
        loop.__exit__(None, None, None)


def test_second_utterance_in_the_same_batch_gets_the_fast_stop_check():
    # Codex 12/08 15:47 막음 1: 한 묶음의 두 번째 말이 빠른 정지 검사 없이 쥐어졌다
    full = Held('헤이 풋홀드 앞으로')
    r, flow, loop = gray_runner(['이 포토 앞으로', '멈춰'], full)
    r._stop_now = lambda heard: (setattr(r, 'stop_gen', r.stop_gen + 1), r.stopped.append(heard))
    try:
        with r.lock:
            r._utterances([tone(0.5), tone(0.5)], False, (1,), False)
        assert r.stopped == ['멈춰'] and r.handled == []
        full.go.set()
        import time as _t
        for _ in range(200):
            if r.full_job is None:
                break
            _t.sleep(.01)
        settle(r)
        assert r.stopped == ['멈춰'] and r.handled == []
    finally:
        full.go.set()
        loop.__exit__(None, None, None)


@pytest.mark.parametrize('mode', ['tail_disabled_dual', 'tail_whisper_only', 'open_window_disabled_dual'])
def test_microphone_never_waits_for_whisper_without_a_fast_model(mode):
    # Codex 12/08 15:47 막음 2 (raw/codex-r6 repro 와 같은 입력): Whisper 단독 · SenseVoice 꺼진 Dual 에서 꼬리 정지 · 깨운 창 판정이
    # Whisper 를 동기로 불러 마이크 판정이 돌아오지 않았다
    import threading as _th
    from foothold_agent.voice.runner import TAIL_STOP_S
    entered, release, done = _th.Event(), _th.Event(), _th.Event()

    def full(pcm):
        entered.set()
        assert release.wait(5)
        return '멈춰'
    r, flow, loop = gray_runner(['unused'], full)
    flow.local.fast = None
    if mode == 'tail_whisper_only':
        flow.local = full
    if mode.startswith('tail'):
        r._why = lambda tail: ('busy', 'echo')
        r.heard_end = r.now()
        r.spoke = [(r.now() - 2, r.now() + 1)]
        pcm = tone(TAIL_STOP_S + .5)
    else:
        flow.until = r.now() + 5
        pcm = tone(.5)

    def feed():
        with r.lock:
            r._utterances([pcm], False, (1,), False)
        done.set()
    try:
        mic = _th.Thread(target=feed)
        mic.start()
        assert entered.wait(2)
        assert done.wait(.15), '마이크 판정이 Whisper 를 기다림'
        release.set()
        mic.join(2)
        settle(r)
        import time as _t
        for _ in range(200):
            if r.stopped and getattr(r, 'full_job', None) is None:
                break
            _t.sleep(.01)
        assert r.stopped and r.handled == []
    finally:
        release.set()
        loop.__exit__(None, None, None)


def test_sensevoice_failing_mid_decode_never_runs_whisper_on_the_microphone():
    # Codex 12/08 15:53 막음 1 (raw/codex-r7 repro.py fallover_mid_decode 와 같은 입력): 아직 trusted 인 Dual 의 빠른 받아쓰기가
    # 판독 도중 예외로 실패하면 Dual.__call__ 이 마이크 실에서 동기 Whisper 로 넘어가 마이크가 막혔다
    import threading as _th
    import time as _t
    entered, release, done = _th.Event(), _th.Event(), _th.Event()

    def full(pcm):
        entered.set()
        assert release.wait(5)
        return '멈춰'
    r, flow, loop = gray_runner(['unused'], full)

    def stop_now(heard):
        r.stop_gen += 1
        r.stopped.append(heard)
    r._stop_now = stop_now

    def fail(pcm):
        raise RuntimeError('test SenseVoice failure')
    flow.local.fast = fail
    assert flow.trusted()

    def feed():
        with r.lock:
            r._utterances([tone(.5)], False, (1,), False)
        done.set()
    try:
        mic = _th.Thread(target=feed)
        mic.start()
        assert entered.wait(2)
        assert done.wait(.15), '마이크 판정이 Whisper 를 기다림'
        assert r.stopped == []
        release.set()
        mic.join(2)
        for _ in range(200):
            if r.stopped and getattr(r, 'full_job', None) is None:
                break
            _t.sleep(.01)
        settle(r)
        assert r.stopped == ['멈춰'] and r.handled == []
    finally:
        release.set()
        loop.__exit__(None, None, None)


def test_cancelled_whisper_wake_does_not_reopen_the_window():
    # Codex 12/08 15:53 막음 2 (raw/codex-r7 stale.py 와 같은 입력): Whisper 단독에서 깨움 말을 받아쓰는 동안 조종권 표식이 바뀌어
    # 일이 취소됐는데, 늦게 온 「헤이 풋홀드」 가 _full_run 의 Flow.step 으로 창을 다시 열어 뒤의 「앞으로 가」 가 명령으로 나갔다
    import threading as _th
    A, B = tone(.5), tone(.7)
    started, release, ended, dispatched = (_th.Event() for _ in range(4))
    mark = [(1,)]

    def full(pcm):
        if len(pcm) == len(A):
            started.set()
            assert release.wait(5)
            return '헤이 풋홀드'
        return '앞으로 가'
    r, flow, loop = gray_runner(['unused'], full)
    flow.local = full
    r._mark_now = lambda: mark[0]
    r.segmenter.feed = lambda chunk: []
    woke = []
    r._wake = lambda *_a, **_k: woke.append(1)
    r.handle = lambda *args: dispatched.set()
    original_done = r._full_done

    def completion(*args):
        original_done(*args)
        ended.set()
    r._full_done = completion
    try:
        with r.lock:
            r._utterances([A], False, mark[0], False)
        assert started.wait(2)
        mark[0] = (2,)
        r.feed(tone(.1))
        assert r.full_job is None and flow.until is None
        release.set()
        assert ended.wait(2)
        assert flow.until is None, '취소된 일의 늦은 깨움이 창을 다시 엶'
        assert woke == []
        with r.lock:
            r._utterances([B], False, mark[0], False)
        assert not dispatched.wait(.5), '이름 없는 「앞으로 가」 가 명령으로 나감'
    finally:
        release.set()
        loop.__exit__(None, None, None)


def test_whisper_only_tail_stop_runs_stop_once():
    # Codex 12/08 15:53 (raw/codex-r7 repro.py tail_whisper_only): 꼬리 Whisper 와 말 전체 Whisper 덤이 같은 말로 STOP 을 두 번 냈다
    import threading as _th
    import time as _t
    from foothold_agent.voice.runner import TAIL_STOP_S
    release = _th.Event()

    def full(pcm):
        assert release.wait(5)
        return '멈춰'
    r, flow, loop = gray_runner(['unused'], full)
    order = []

    def stop_now(heard):
        r.stop_gen += 1
        order.append('stop')
    r._stop_now = stop_now
    flow.local = full
    r._why = lambda tail: ('busy', 'echo')
    r.heard_end = r.now()
    r.spoke = [(r.now() - 2, r.now() + 1)]
    try:
        def feed():
            with r.lock:
                r._utterances([tone(TAIL_STOP_S + .5)], False, (1,), False)
        assert _returns_within(feed, .15), '마이크 판정이 Whisper 를 기다림'
        release.set()
        settle(r)
        _t.sleep(.05)
        settle(r)
        assert order == ['stop']
    finally:
        release.set()
        loop.__exit__(None, None, None)

"""Go2 X 12/07 16:49 ~ 16:54 실기 음성 시험 고침 다섯 (/home/jay/data/foothold/voice-1654/REPORT.md 6 절 표).

1 깨움 판정 줄에 받아쓴 글 (빠른 글 · Whisper) · 별칭 포톨트  2 「다시 말씀해 주세요」 뒤 깨운 창 다시 열기
3 늦은 대답 + 명령 한 덩어리의 서버 다시 받아쓰기는 대답 길이만큼 앞을 자름  4 음성 lease 놓기 · 일어선 직후 걸음 말 없음
5 자세 명령의 알아들음 말은 결과 뒤 (거절이면 거절 까닭 하나만).
"""
import logging
import re
from types import SimpleNamespace

import pytest

from foothold_agent.voice import runner as R, sound
from foothold_agent.voice.runner import Runner
from foothold_agent.voice.wake import Flow, match
from test_voice_fast_wake import Shifted, Stt
from test_voice_wake import Clock, LoopThread, quiet, tone

NAMES = ['풋홀드']


def test_wake_decision_line_carries_the_heard_texts(caplog):
    # 1: 빠른 글 셋 (기본 · 위상 둘) · Whisper 글을 깨움 판정 줄 하나에, 글마다 길이 제한
    long = '가' * 40
    fast, full = Shifted('해구.', ['해 구', long]), Stt('헤이 홀드 오늘')
    flow = Flow(R.Dual(fast, full), R.sense_names(NAMES), now=Clock())
    with LoopThread() as loop:
        r = Runner(SimpleNamespace(play=lambda p: None, close=lambda: None, chunks=lambda: iter([])), flow,
                   lambda _: None, SimpleNamespace(execute=None), loop, now=flow.now)
        assert flow.step(b'x') == ('ignore', None)
        with caplog.at_level(logging.WARNING, logger='foothold.voice'):
            r._trace('ignore', flow.now(), ())
            r._trace('stop_only_ignored', flow.now(), ('busy',))
    lines = [rec.getMessage() for rec in caplog.records]
    # 받아쓴 글은 기본으로 하나도 남기지 않고 글자 수 · 깨움 비슷함 점수만 (Codex a2d9 · f3a3 막음)
    assert re.search(r' fast=#2:\d\.\d\d\|#2:\d\.\d\d\|#40:\d\.\d\d whisper=#6:\d\.\d\d$', lines[0]), lines[0]
    assert 'fast=' not in lines[1], '한 판정의 글은 한 줄에만'


@pytest.mark.parametrize('text, kind', [('이 포톨트', 'wake'), ('데이 포톨트', 'wake'), ('에이 플러스', 'ignore'), ('이 포토', 'ignore'),
                                        ('테이프 좀 줘', 'ignore'), ('헤이 톨게이트', 'ignore'),
                                        # 별칭은 깨움에만 (Codex 3ede 막음 3): 정지 · 한 호흡 명령으로 넓히지 않는다
                                        ('이 포톨트 그만', 'ignore'), ('포톨트 사진 그만', 'ignore'), ('이 포톨트 앉아', 'ignore'),
                                        ('헤이 포톨트 정지', 'stop'), ('헤이 풋홀드 앉아', 'command')])
def test_wake_only_alias(text, kind):
    from foothold_agent.voice.wake import stop_said
    flow = Flow(lambda pcm: text, R.sense_names(NAMES), now=Clock())
    assert flow.step(b'x')[0] == kind
    assert '포톨트' not in R.sense_names(NAMES) and stop_said(text, flow.names) == (kind == 'stop')


def test_one_breath_command_logs_only_the_wake_words(monkeypatch):
    # Codex 3ede 막음 4: 「헤이 풋홀드 앉아」 의 명령 글이 기록에 남음 (깨움 글 모으기를 켠 때도 깨움 부분만)
    monkeypatch.setenv('FOOTHOLD_VOICE_LOG_WAKE_TEXT', '1')
    flow = Flow(lambda pcm: '헤이 풋홀드 앉아', R.sense_names(NAMES), now=Clock())
    assert flow.step(b'x')[0] == 'command'
    assert flow.heard_log == (['헤이풋홀드'], None)
    flow = Flow(lambda pcm: '멈춰', R.sense_names(NAMES), now=Clock())
    assert flow.step(b'x')[0] == 'stop' and flow.heard_log[0][0].startswith('#2:')


@pytest.mark.parametrize('text, logged', [
    ('엎드려.', '#3'), ('The weather is nice today', '#21'), ('오늘 날씨가 좋아요.', '#8'), ('멈추려.', '#3'),
    ('헤이 포톨트 앉아', '헤이포톨트'), ('이 포톨트 그만', '이포톨트'), ('데이프톨린!', '데이프톨린'), ('에이프 돌.', '에이프돌')])
def test_log_keeps_only_wake_like_text(text, logged, monkeypatch):
    # Codex a2d9 막음: 닫힌 창 ignore 줄에 단독 명령 · 일상 문장 · 「헤이 포톨트 앉아」 의 명령 글이 남음.
    # 깨움 글 모으기 (FOOTHOLD_VOICE_LOG_WAKE_TEXT=1) 를 켠 때만 깨움 비슷한 부분이 남고, 기본은 글이 하나도 없다 (Codex f3a3)
    monkeypatch.setenv('FOOTHOLD_VOICE_LOG_WAKE_TEXT', '1')
    flow = Flow(lambda pcm: text, R.sense_names(NAMES), now=Clock())
    flow.step(b'x')
    assert flow.heard_log[0][0] == logged or (logged.startswith('#') and flow.heard_log[0][0].startswith(logged + ':'))
    monkeypatch.delenv('FOOTHOLD_VOICE_LOG_WAKE_TEXT')
    flow = Flow(lambda pcm: text, R.sense_names(NAMES), now=Clock())
    flow.step(b'x')
    assert re.fullmatch(r'#\d+:\d\.\d\d', flow.heard_log[0][0]), flow.heard_log


@pytest.mark.parametrize('first', ['앞으로 가', '오늘 일정은 끝나고 꼭 확인해 주세요', '이 표를 출력해 주세요'])
def test_fast_wake_peek_logs_no_text(first):
    # Codex f3a3 막음 2: 빠른 깨움 (peek) 의 첫 STT 글이 글자 수 변환 없이 판정 줄에 남음
    flow = Flow(R.Dual(Shifted(first, ['헤이 풋홀드']), Stt('')), R.sense_names(NAMES), now=Clock())
    assert flow.step(b'x', peek=True) == ('wake', None)
    fast, full = flow.heard_log
    assert full is None and all(re.fullmatch(r'#\d+:\d\.\d\d', t) for t in fast), fast


@pytest.mark.parametrize('text', ['이 표를 출력해 주세요', '헤이 풋홀드', '앞으로 가'])
def test_no_names_logs_length_only(text):
    # Codex f3a3 막음 3: 이름 없이 안내만 켜는 모드 (FOOTHOLD_SETUP_VOICE=1) 에서 self.names[0] IndexError 로 음성 입력이 닫힘
    flow = Flow(lambda pcm: text, [], now=Clock())
    assert flow.step(b'x')[0] == 'ignore'
    assert flow.heard_log == ([f'#{len(text.replace(" ", ""))}'], None)


@pytest.mark.parametrize('heard, kind, rest', [
    ('다시 말씀해 주세요.', 'echo', None), ('명령을 이해하지 못했습니다. 다시 말씀해 주세요.', 'echo', None),
    ('주세요 엎드려', 'command', '엎드려'), ('다시 말씀해 주세요 엎드려', 'command', '엎드려'), ('엎드려', 'command', '엎드려'),
    ('앉아', 'command', '앉아'), ('멈춰', 'stop', '멈춰')])
def test_reopened_window_strips_the_retry_echo(heard, kind, rest):
    # Codex 3ede 막음 2: 「다시 말씀해 주세요」 의 메아리가 명령으로 서버에 가 재안내를 4 번 되풀이
    flow = Flow(lambda pcm: heard, NAMES, now=Clock())
    flow.until, flow.retry_said = flow.now() + 6, R.SAID['unknown']
    assert flow.step(b'x' * 3200)[0] == kind
    if kind == 'echo':
        assert flow.until is not None and flow.retry_said, '메아리는 버리고 창은 그대로'
    else:
        assert flow.last['heard'] == rest and flow.retry_said is None


def unknown_runner(loop, clock, relay, calls):
    async def execute(result, **kw):
        calls.append(result.get('command'))
        return 'unknown' if result.get('command') is None else 'sent'
    io = SimpleNamespace(play=lambda p: calls.append(('play', len(p))), close=lambda: None, chunks=lambda: iter([]))
    flow = Flow(R.Dual(Stt('x'), Stt('x')), R.sense_names(NAMES), now=lambda: clock[0])
    r = Runner(io, flow, relay, SimpleNamespace(execute=execute, audit=lambda *a, **k: None), loop, now=lambda: clock[0])
    r.replies = SimpleNamespace(pcm=lambda *names, **kw: tone(0.3))
    return r, flow


def test_unknown_reply_reopens_the_wake_window():
    # 2: 12/07 16:52 「이해하지 못했습니다, 다시 말씀해 주세요」 뒤 다시 한 「엎드려」 가 창 밖 말로 판정됨
    clock, calls = [100.], []
    with LoopThread() as loop:
        r, flow = unknown_runner(loop, clock, lambda wav, heard=None: {'command': None}, calls)
        assert flow.until is None
        assert r.handle(tone(0.5), heard='엎드려') == 'unknown'
    assert flow.until == pytest.approx(100. + flow.listen_s), '다시 한 말은 깨운 창 안 명령'
    flow.until = None
    with LoopThread() as loop:   # 알아들은 명령 뒤에는 열지 않는다
        r, flow = unknown_runner(loop, clock, lambda wav, heard=None: {'command': 'forward'}, calls)
        r.handle(tone(0.5), heard='앞으로')
    assert flow.until is None


def test_server_retry_cuts_the_ack_echo_off_the_front():
    # 3: 12/07 16:51 늦은 「네 말씀하세요」 + 「엎드려」 한 덩어리 → 서버 Whisper 가 대답만 적고 명령을 버림
    clock, calls, sent = [100.], [], []

    def relay(wav, heard=None):
        sent.append((heard, len(wav)))
        return {'command': None}
    utterance = quiet(0.1) + tone(1.9)
    with LoopThread() as loop:
        r, _ = unknown_runner(loop, clock, relay, calls)
        r.handle(utterance, heard='엎드려', ack_s=1.2)
        r.handle(utterance, heard='엎드려')            # 대답 메아리를 떼지 않은 말은 그대로
        r.handle(tone(1.3), heard='엎드려', ack_s=1.2)  # 자르면 0.3 s 도 안 남는 말은 그대로
    whole = len(sound.to_wav(utterance))
    assert sent[0] == ('엎드려', whole) and sent[1] == (None, whole - int(1.2 * 16000) * 2)
    assert sent[3] == (None, whole)
    assert sent[5] == (None, len(sound.to_wav(tone(1.3))))


def test_wake_in_the_window_marks_the_ack_echo():
    flow = Flow(lambda pcm: '네 말씀하세요 엎드려', NAMES, now=Clock())
    flow.until = flow.now() + 6
    assert flow.step(b'x' * 3200)[0] == 'command' and flow.last['ack'] is True
    flow = Flow(lambda pcm: '엎드려', NAMES, now=Clock())
    flow.until = flow.now() + 6
    assert flow.step(b'x' * 3200)[0] == 'command' and flow.last['ack'] is False


class PostureActor:
    def __init__(self, outcome):
        self.outcome, self.order = outcome, []

    async def execute(self, result, **kw):
        self.order.append(('execute', result['command']))
        return self.outcome


@pytest.mark.parametrize('outcome, want', [('sent', ['execute', 'ack-sit']), ('latched', ['execute', 'latched-sit'])])
def test_posture_ack_follows_the_result(outcome, want):
    # 5: 12/07 16:53 「앉아」 → 「네 알겠습니다」 뒤 「잠금 중입니다」. 결과를 안 뒤에 알아들음 말, 거절이면 거절 말 하나
    clock = [100.]
    actor = PostureActor(outcome)
    with LoopThread() as loop:
        io = SimpleNamespace(play=lambda p: None, close=lambda: None, chunks=lambda: iter([]))
        r = Runner(io, Flow(lambda p: '', NAMES, now=lambda: clock[0]), lambda wav: {'command': 'sit'}, actor, loop,
                   now=lambda: clock[0])
        r.say = lambda *names, **kw: actor.order.append(('say', names[0])) or True
        r.handle(tone(0.5))
    assert [name for _, name in actor.order] == [w if w != 'execute' else 'sit' for w in want]


def test_drive_ack_still_comes_before_the_motion():
    clock = [100.]
    actor = PostureActor('done')
    with LoopThread() as loop:
        io = SimpleNamespace(play=lambda p: None, close=lambda: None, chunks=lambda: iter([]))
        r = Runner(io, Flow(lambda p: '', NAMES, now=lambda: clock[0]), lambda wav: {'command': 'forward'}, actor, loop,
                   now=lambda: clock[0])
        r.say = lambda *names, **kw: actor.order.append(('say', names[0])) or True
        r.handle(tone(0.5))
    assert actor.order[:2] == [('say', 'ack-forward'), ('execute', 'forward')]


class LeaseActor:
    def __init__(self):
        self.state = {'ready': True, 'policy': False, 'latch': False, 'cause': None, 'run': False, 'lease': False,
                      'server': True, 'lease_end': None}

    def cues(self):
        return dict(self.state)

    def mark(self):
        return ('m',)


def test_voice_owner_lease_release_is_not_control_end(tmp_path):
    # 4: 12/07 16:50 「일어나」 뒤 「조종을 종료하겠습니다」 (서버 음성 주인 lease 놓기 · cause lease_release)
    for name in ('control-start', 'control-end'):
        (tmp_path / f'{name}.wav').write_bytes(sound.to_wav(tone(0.3)))
    clock, played, actor = Clock(), [], LeaseActor()
    io = SimpleNamespace(play=played.append, close=lambda: None, chunks=lambda: iter([]))
    r = Runner(io, Flow(lambda p: '', NAMES, now=clock), lambda wav: {}, actor, None, now=clock,
               replies=sound.Replies(str(tmp_path)))
    r.ready_said, r.periodic_at = True, clock()

    def step(busy=False, **change):
        actor.state.update(change)
        r.busy_until = clock() + 1 if busy else 0.0
        clock.t += 0.2
        r.cue_at.clear()
        r.feed(sound.CUE_TICK)
        out, played[:] = len(played), []
        return out
    step()
    assert step(busy=True, lease=True) == 0           # 음성 명령이 도는 동안 생긴 조종권
    assert step(lease=False, lease_end='lease_release') == 0, '음성 lease 놓기는 조종 끝 말이 아님'
    assert step(lease=True, lease_end=None) == 1      # 앱이 조종 시작 (음성 명령 없음)
    assert step(lease=False, lease_end='lease_release') == 1, '앱 조종을 놓은 것은 그대로 조종 끝 말'


def test_no_gait_cue_right_after_standing_up(tmp_path):
    # 4: 12/07 16:50 일어섬 말 뒤 「스포츠 모드, 준비 완료했습니다」 (1002 → 100)
    from test_voice_gait_cues import rig, said
    r, played, run = rig(tmp_path)
    run(3, None, stand='down')
    run(1, None, stand='up')
    run(3, 'sport', stand='up')
    assert said(played) == []
    run(R.STAND_GAP_S, 'sport', stand='up')
    run(2, 'classic', stand='up')                     # 선 뒤 한참 지나 바꾼 모드는 그대로 말한다
    assert said(played) == ['gait-classic']


@pytest.mark.parametrize('reopened, sent', [(True, ['엎드려']), (False, [])])
def test_command_right_after_the_retry_reply_is_heard(reopened, sent):
    # Codex 3ede 막음 1: 재안내 끝 0.12 s 뒤 「엎드려」 가 대답 뒤 0.6 s (busy) · 그 사이 시작 (seg_busy) 때문에 정지만 판정
    clock, got = [100.], []
    with LoopThread() as loop:
        io = SimpleNamespace(play=lambda p: None, close=lambda: None, chunks=lambda: iter([]))
        flow = Flow(lambda pcm: '엎드려', NAMES, now=lambda: clock[0])
        r = Runner(io, flow, lambda wav, heard=None: None, SimpleNamespace(execute=None), loop, now=lambda: clock[0])
        r._mark_now = lambda: (1,)
        r._watch = lambda **kwargs: None
        r.handle = lambda audio, mark, heard: got.append(heard)
        r.segmenter = SimpleNamespace(speaking=False, feed=lambda chunk: [tone(0.6)])
        if reopened:
            r._reopen(True)
        else:
            flow.until = clock[0] + flow.listen_s   # 보통 깨운 창: 대답 뒤 0.6 s 는 예전처럼 정지만
        r.busy_until = clock[0] + 0.6
        r.feed(b'x' * 640)
        if r.worker:
            r.worker.join(2)
    assert got == sent

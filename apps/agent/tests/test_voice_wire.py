"""12/01 MeloTTS 말소리 묶음 (apps/agent/voice-replies) 을 코드가 부르는 자리 (mai 00:07).

- 일어서기 성공 → done-stand (「일어났습니다」)
- 임무 중이라 거절 → run_active (「지금은 임무 중이라 못 해요」) 하나만. mission-active 는 겹쳐 내지 않는다
- 이 실행에서 페어링을 마침 → registered (「로봇이 풋홀드에 등록되었습니다」) 한 번, 인사보다 먼저
- 페어링 코드를 받음 → pair-code 뒤 digit-N 한 자씩
- 파일 · 폴더가 없으면 한 줄 기록 · 멈추지 않음
"""
import pytest
import asyncio
import logging
from pathlib import Path

from test_voice_wake import Clock, LoopThread, fake_relay, quiet, scripted_local, tone, NAMES
from foothold_agent.voice import runner as voice_runner
from foothold_agent.voice import sound
from foothold_agent.voice.runner import CUES, REPLY, READY_RETRY_S, Runner
from foothold_agent.voice.wake import Flow


@pytest.fixture(autouse=True)
def _no_voice_clock():
    """attach 가 켜는 voice 줄 시각 (runner.clock) 을 시험마다 걷는다: 다른 시험의 줄 맞춤이 순서에 따라 깨지지 않게."""
    import logging
    from foothold_agent.voice.runner import _Clock
    yield
    log = logging.getLogger('foothold.voice')
    log.filters[:] = [f for f in log.filters if not isinstance(f, _Clock)]

REPLIES = Path(__file__).resolve().parents[1] / 'voice-replies'
COMMANDS = ('forward', 'back', 'left', 'right', 'turn_left', 'turn_right', 'turn_around', 'sit', 'stand', 'lie_down')


def real(name):
    return sound.read_wav(str(REPLIES / f'{name}.wav'))


class StubActor:
    """서버 결과 하나를 정해진 한 일 (outcome) 로. 로봇 상태는 frames 차례 (끝이면 마지막)."""

    def __init__(self, outcome='done', frames=None):
        self.outcome = outcome
        self.frames, self.i = frames or [{'ready': False, 'policy': False, 'latch': False, 'cause': None, 'run': False}], 0
        self.executed = []

    async def execute(self, result, *, mark=None, **extra):
        self.executed.append(result.get('command'))
        return self.outcome

    def audit(self, *a, **k):
        pass

    def cues(self):
        frame = self.frames[min(self.i, len(self.frames) - 1)]
        self.i += 1
        return frame

    def mark(self):
        return ('m',)


def frame(**kw):
    return {'ready': True, 'policy': False, 'latch': False, 'cause': None, 'run': False, **kw}


def run(texts, results, actor, *, folder=REPLIES, pcm=None, play=None):
    pcm = pcm if pcm is not None else (quiet(1) + b''.join(tone(0.6) + quiet(0.8) for _ in texts) + quiet(1))
    io = sound.Recorded([])
    io.pcms = []
    clock = Clock()
    box = {}

    def chunks():
        for i in range(0, len(pcm), 3200):
            if box['r'].worker is not None:
                box['r'].worker.join(10)
            clock.t += 0.1
            yield pcm[i:i + 3200]
        if box['r'].worker is not None:
            box['r'].worker.join(10)
    io.chunks = chunks
    io.play = play or (lambda p: io.pcms.append(p))
    with LoopThread() as loop:
        r = box['r'] = Runner(io, Flow(scripted_local(texts), NAMES, now=clock), fake_relay(list(results)), actor, loop,
                              now=clock, replies=sound.Replies(str(folder) if folder else None))
        r.run()
    return r, io


# ---------------------------------------------------------------- 묶음 파일이 코드가 부르는 이름을 다 덮음

def test_bundle_has_every_name_the_code_plays():
    names = {f for _, files in CUES.values() for f in files[:1]}
    names |= set(REPLY) | {'wake'} | {f'done-{c}' for c in COMMANDS} | {'pair-code'} | {f'digit-{d}' for d in range(10)}
    from foothold_agent.voice.runner import ACT, WHY  # 앱 동작 단추 일곱 (시작 · 못 함) 과 까닭 한 마디 (12/03)
    names |= {f'act-{a}' for a in ACT} | {'act-no'} | {f'why-{w}' for w in WHY}
    names -= {'status'}  # status_<무엇> 여섯이 다 있어 status.wav 는 쓰이지 않음 (README)
    missing = sorted(n for n in names if not (REPLIES / f'{n}.wav').is_file())
    assert missing == []
    for n in names:
        real(n)  # 16 kHz mono s16 (아니면 ValueError)


def test_bundle_is_loud_and_not_clipped():
    """팀장 12/03 05:25 「순정 소리보다 5 배 작다」: 옛 판은 최고 진폭 0.2 (-14 dBFS). 이제 make.py level (-12 LUFS · -1 dBTP).
    모든 파일 최고 표본이 -3 dBFS (0.708) 위 · -1 dBFS (0.891) 아래여야 한다 (작게 되돌아감 · 찢어짐 둘 다 잡음)."""
    from array import array
    for path in sorted(REPLIES.glob('*.wav')):
        top = max(abs(x) for x in array('h', sound.read_wav(str(path)))) / 32768
        assert 0.708 <= top <= 0.891, (path.name, round(top, 3))


# ---------------------------------------------------------------- 명령 대답

def test_stand_done_says_done_stand():
    r, io = run(['헤이 풋홀드', '일어서'], [{'transcript': '일어서', 'command': 'stand'}], StubActor('done'))
    # 로봇이 직접 한 일 (화면으로 보냄이 아님): 알아들음 말 없이 한 일만 (받아들여 실행될 때만 알아들음 · 12/04)
    assert io.pcms == [real('wake'), real('done-stand')]


def test_latched_refusal_says_only_the_latch_reason():
    """팀장 12/04 00:4x 「일어나」: 「알아들었습니다」 뒤 정지 잠금 거절. 막힌 명령은 알아들음 말을 내지 않는다."""
    for command, said in (('stand', '일어나'), ('forward', '앞으로 가')):
        r, io = run(['헤이 풋홀드', said], [{'transcript': said, 'command': command}], StubActor('latched'))
        assert real('ack') not in io.pcms
        assert len(io.pcms) == 2  # 깨움 · 까닭


def test_run_active_refusal_says_run_active_once_not_mission_active():
    r, io = run(['헤이 풋홀드', '앞으로 가'], [{'transcript': '앞으로 가', 'command': 'forward'}], StubActor('run_active'))
    assert io.pcms == [real('wake'), real('run_active')]  # 거절: 알아들음 없이 까닭만
    assert real('mission-active') not in io.pcms


# ---------------------------------------------------------------- 등록 알림

def test_registered_cue_wording():
    assert CUES['registered'] == ('로봇이 풋홀드에 등록되었습니다', ('registered',))


def registered_run(fail=lambda t: False, frames=None):
    tries = []
    box = {}

    def play(p):
        tries.append(p)
        if fail(len(tries)):
            raise ConnectionError('audiohub enter 3104')
        box['io'].pcms.append(p)
    actor = StubActor(frames=frames or [frame(ready=False)] * 3 + [frame()])
    orig = Runner.__init__

    def init(self, *a, **k):
        orig(self, *a, **k)
        self.registered()
        box['io'] = self.io
    try:
        Runner.__init__ = init
        r, io = run([], [], actor, pcm=quiet(12), play=play)
    finally:
        Runner.__init__ = orig
    return r, io, tries


def test_registered_said_once_before_ready():
    r, io, _ = registered_run()
    assert io.pcms == [real('registered'), real('ready')]
    assert r.cue_log.count('registered') == 1 and not r.registered_pending


def test_registered_retried_when_the_speaker_fails():
    r, io, tries = registered_run(fail=lambda n: n <= 2)
    assert io.pcms == [real('registered'), real('ready')]
    assert len(tries) == 4 and r.cue_log.count('registered') == 3 and not r.registered_pending
    assert READY_RETRY_S > 0


def test_registered_without_sound_file_logs_and_moves_on(tmp_path, caplog):
    caplog.set_level('INFO', logger='foothold.voice')
    (tmp_path / 'ready.wav').write_bytes((REPLIES / 'ready.wav').read_bytes())
    actor = StubActor(frames=[frame()])
    orig = Runner.__init__

    def init(self, *a, **k):
        orig(self, *a, **k)
        self.registered()
    try:
        Runner.__init__ = init
        r, io = run([], [], actor, folder=tmp_path, pcm=quiet(3))
    finally:
        Runner.__init__ = orig
    assert io.pcms == [real('ready')] and not r.registered_pending
    assert sum('registered' in m and 'no sound file' in m for m in caplog.messages) == 1


# ---------------------------------------------------------------- 페어링 코드 읽기

def test_pair_code_pcm_is_pair_code_then_each_digit():
    pcm = voice_runner.pair_code_pcm(sound.Replies(str(REPLIES)), '305918')
    parts = [real('pair-code')] + [real(f'digit-{d}') for d in '305918']
    for part in parts:
        assert part in pcm
    at = [pcm.index(p) for p in parts]
    assert at == sorted(at)


def test_pair_code_pcm_missing_digit_is_none(tmp_path):
    for name in ['pair-code'] + [f'digit-{d}' for d in range(10) if d != 7]:
        (tmp_path / f'{name}.wav').write_bytes((REPLIES / f'{name}.wav').read_bytes())
    replies = sound.Replies(str(tmp_path))
    assert voice_runner.pair_code_pcm(replies, '123456') is not None
    assert voice_runner.pair_code_pcm(replies, '123457') is None


def test_pair_code_rejects_non_digits():
    replies = sound.Replies(str(REPLIES))
    for bad in (None, '', '12a456', '１２３', '../1', 123456):
        assert voice_runner.pair_code_pcm(replies, bad) is None


class Speaker:
    def __init__(self, error=None):
        self.played, self.error = [], error

    def play(self, pcm):
        if self.error:
            raise self.error
        self.played.append(pcm)


def env(**kw):
    return {'FOOTHOLD_VOICE_NAME': '풋홀드', 'FOOTHOLD_VOICE_REPLIES': str(REPLIES), **kw}


def test_announce_pair_code_plays_once_and_never_logs_the_code(caplog):
    caplog.set_level('DEBUG')
    speaker = Speaker()
    thread = voice_runner.announce_pair_code(env(), '305918', speaker_factory=lambda e: speaker)
    thread.join(5)
    assert speaker.played == [voice_runner.pair_code_pcm(sound.Replies(str(REPLIES)), '305918')]
    assert '305918' not in caplog.text


def test_announce_pair_code_off_without_voice_name():
    made = []
    assert voice_runner.announce_pair_code({'FOOTHOLD_VOICE_REPLIES': str(REPLIES)}, '305918',
                                           speaker_factory=lambda e: made.append(e)) is None
    assert made == []


def test_announce_pair_code_missing_files_one_line_no_speaker(tmp_path, caplog):
    caplog.set_level('INFO', logger='foothold.voice')
    made = []
    out = voice_runner.announce_pair_code(env(FOOTHOLD_VOICE_REPLIES=str(tmp_path)), '305918',
                                          speaker_factory=lambda e: made.append(e))
    assert out is None and made == []
    lines = [m for m in caplog.messages if 'pair-code' in m]
    assert len(lines) == 1 and '305918' not in caplog.text


def test_announce_pair_code_speaker_error_is_one_line(caplog):
    caplog.set_level('INFO', logger='foothold.voice')
    for factory in (lambda e: Speaker(ConnectionError('audiohub enter 3104')),
                    lambda e: (_ for _ in ()).throw(OSError('dds down'))):
        caplog.clear()
        voice_runner.announce_pair_code(env(), '305918', speaker_factory=factory).join(5)
        lines = [m for m in caplog.messages if 'pair-code' in m]
        assert len(lines) == 1 and '305918' not in caplog.text


def test_announce_pair_failed_plays_the_file_once_and_is_off_without_voice_name(tmp_path, caplog):
    speaker = Speaker()
    voice_runner.announce_pair_failed(env(), speaker_factory=lambda e: speaker).join(5)
    assert speaker.played == [sound.Replies(str(REPLIES)).pcm('pair-failed', chime=False)] and speaker.played[0]
    made = []
    assert voice_runner.announce_pair_failed({'FOOTHOLD_VOICE_REPLIES': str(REPLIES)},
                                             speaker_factory=lambda e: made.append(e)) is None
    caplog.set_level('INFO', logger='foothold.voice')
    assert voice_runner.announce_pair_failed(env(FOOTHOLD_VOICE_REPLIES=str(tmp_path)),
                                             speaker_factory=lambda e: made.append(e)) is None
    assert made == [] and len([m for m in caplog.messages if 'pair-failed' in m]) == 1


# ---------------------------------------------------------------- 폴더가 없을 때

def test_attach_warns_once_when_replies_folder_missing(monkeypatch, tmp_path, caplog):
    caplog.set_level('WARNING', logger='foothold.voice')
    monkeypatch.setattr(voice_runner, 'Local', lambda *a, **k: (lambda pcm: ''))
    monkeypatch.setattr(voice_runner, 'make_io', lambda env, report: sound.Recorded([]))
    for folder, warned in ((str(tmp_path / 'nope'), 1), (str(REPLIES), 0)):
        caplog.clear()
        loop = asyncio.new_event_loop()
        try:
            runner = voice_runner.attach(None, env(FOOTHOLD_VOICE_REPLIES=folder, FOOTHOLD_VOICE_STT='local'),
                                         token='t', ws_url='ws://127.0.0.1/x', loop=loop, actor=StubActor())
            runner.close()
        finally:
            loop.close()
        lines = [m for m in caplog.messages if 'replies folder' in m]
        assert len(lines) == warned and 'nope' not in caplog.text


def test_announce_setup_plays_each_setup_cue_and_refuses_unknown_names():
    for name in voice_runner.SETUP_CUES:
        speaker = Speaker()
        voice_runner.announce_setup(env(), name, speaker_factory=lambda e: speaker).join(5)
        assert speaker.played == [sound.Replies(str(REPLIES)).pcm(name, chime=False)] and speaker.played[0]
    try:
        voice_runner.announce_setup(env(), '../secret', speaker_factory=lambda e: Speaker())
    except ValueError:
        pass
    else:
        raise AssertionError('unknown cue must be refused')


def test_r103_ack_and_r107_held_lines():
    """팀장 R103: 행동 명령 대답은 「네, 알겠습니다.」 하나 (명령마다 다른 「알아들었습니다 …」 아님). R107: 조종권 거절 글귀."""
    import ast
    src = (REPLIES / 'make.py').read_text(encoding='utf-8')
    start = src.index('SAY = {') + 6
    say = ast.literal_eval(src[start:src.index('\n}\n', start) + 2])
    assert say['ack'] == '네, 알겠습니다.'
    assert say['held'] == '현재 조종권이 없습니다. 조종권 요청을 진행하세요.' == say['why-held']
    assert not [name for name in say if name.startswith('ack-')]
    assert not list(REPLIES.glob('ack-*.wav')) and (REPLIES / 'ack.wav').is_file()


def test_every_action_command_says_the_one_r103_ack():
    for command, said in (('forward', '앞으로 가'), ('turn_left', '왼쪽으로 돌아'), ('sit', '앉아'), ('return', '충전해')):
        r, io = run(['헤이 풋홀드', said], [{'transcript': said, 'command': command}], StubActor('sent'))
        assert io.pcms == [real('wake'), real('ack')], command

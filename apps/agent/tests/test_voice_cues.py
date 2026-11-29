"""11/30 팀장 00:26: 「헤이 풋홀드」 부른 뒤 멈춰 · 앞으로 가 · 돌아 · 앉아 · 엎드려 (앱 「부르기」 없이),
켜지면 「풋홀드, 준비됐습니다」 한 번, 정책 켬 · STOP · 임무 시작에 짧은 말.

움직임은 늘 같은 Hub 문 (조종권 · 정지 잠김 · STOP 먼저) 으로만. 앉아 · 엎드려는 Session 의 자세 길 (posture_handler).
"""
import asyncio
from pathlib import Path
import sys

import pytest

from test_voice_wake import (FORWARD, Clock, LoopThread, actor, fake_relay, h, moved, quiet,  # noqa: F401 (h 는 fixture)
                             scripted_local, tone, voice_events, NAMES)
from foothold_agent.mujoco_bridge.posture import SimPosture
from foothold_agent.safety.core import STATE_STALE
from foothold_agent.voice import sound
from foothold_agent.voice.runner import CUES, Runner
from foothold_agent.voice.wake import Flow

TURN_AROUND = {'transcript': '돌아', 'command': 'turn_around', 'drive': {'axes': [0.0, 0.0, 0.8], 'duration_s': 3.9}}


def sit(said):
    return {'transcript': said, 'command': 'sit', 'drive': None, 'posture': 'stand_down'}


# ---------------------------------------------------------------- 알림 말 (글 · 파일 이름)

def test_cue_wording():
    assert CUES['ready'][0] == '풋홀드, 준비됐습니다'
    assert CUES['policy'][0] == '정책을 켰습니다'
    assert CUES['stop'][0] == '정지했습니다'
    assert CUES['mission'][0] == '임무를 시작합니다'
    assert CUES['ready'][1][0] == 'ready' and CUES['stop'][1] == ('cue-stop', 'stopped')
    assert all('—' not in text for text, _ in CUES.values())


def test_server_words_map_the_five_commands():
    root = Path(__file__).resolve().parents[3]
    sys.path.insert(0, str(root))
    try:
        from apps.server.fh_server import voice as server_voice
    except Exception:
        pytest.skip('server module not importable in this venv')
    finally:
        sys.path.remove(str(root))
    assert server_voice.parse('멈춰') == 'stop'
    assert server_voice.parse('앞으로 가') == 'forward'
    assert server_voice.parse('돌아') == 'turn_around'
    for said in ('앉아', '엎드려'):
        assert server_voice.parse(said) == 'sit'
        assert server_voice.result(said, 'sit').posture == 'stand_down'


# ---------------------------------------------------------------- 앉아 · 엎드려 (자세 길)

def posture_hub(h):
    """MuJoCo 다리 (mujoco_bridge) 처럼 Hub 의 Session 에 자세 처리기를 꽂고, 서 있는 몸을 알린다."""
    sent = []
    h.hub.session.posture_handler = SimPosture(sent.append, now=h.clock)
    h.hub.session.update_telemetry({'posture_sample': ('STANDING', True, h.clock.t)})
    return sent


def lying_actor(h, sent):
    a = actor(h)

    async def sleep(s):  # 자세 명령이 몸에 닿으면 다음 순간 엎드린 몸을 알림
        h.clock.t = round(h.clock.t + s, 6)
        if sent:
            h.hub.session.update_telemetry({'posture_sample': ('LYING', True, h.clock.t)})
        h.state(False)
        h.hub.tick()
    a.sleep = sleep
    return a


@pytest.mark.parametrize('said', ['앉아', '엎드려'])
def test_sit_goes_through_the_posture_path(h, said):
    sent = posture_hub(h)
    before = len(h.outputs)
    a = lying_actor(h, sent)
    assert asyncio.run(a.execute(sit(said))) == 'done'
    assert sent == ['stand_down'] and not moved(h, before)
    core = h.hub.session.core
    assert core.latch and core.latch_cause == 'posture_requested'  # 앱 자세 단추와 같이 잠김 (다시 걸으려면 앱에서 풀기)
    assert h.hub.owner is None and a.device not in [p.device for p in h.hub.peers.values()]
    event = voice_events(h)[-1]
    assert event['command'] == 'sit' and event['outcome'] == 'done' and '앉기 했습니다' in event['reason']


def test_sit_refused_while_latched(h):
    sent = posture_hub(h)
    h.hub.stop(cause='user_stop')
    assert asyncio.run(lying_actor(h, sent).execute(sit('앉아'))) == 'latched'
    assert sent == [] and h.hub.owner is None


def test_sit_refused_when_someone_else_holds_control(h):
    sent = posture_hub(h)
    peer, _ = h.moving()
    h.cmd(peer, 0)
    assert asyncio.run(lying_actor(h, sent).execute(sit('앉아'))) == 'held'
    assert sent == [] and h.hub.owner is peer


def test_sit_without_a_posture_path_is_unsupported(h):
    # 실기 Hub (go2_direct runtime) 에는 아직 자세 처리기가 없다: 몸에 닿는 새 길을 열지 않고 「앱에서」
    assert h.hub.session.posture_handler is None
    assert asyncio.run(actor(h).execute(sit('앉아'))) == 'unsupported'


def test_stop_during_sit_cuts_it(h):
    sent = posture_hub(h)
    a = actor(h)

    async def sleep(s):  # 몸은 아직 엎드리는 중 · 앱 STOP 이 들어옴
        h.clock.t = round(h.clock.t + s, 6)
        h.state(False)
        h.hub.tick()
        if h.clock.t > 0.3 and h.hub.session.core.latch_cause == 'posture_requested':
            h.hub.stop(cause='user_stop')
    a.sleep = sleep
    assert asyncio.run(a.execute(sit('앉아'))) == 'interrupted'
    assert sent[0] == 'stand_down' and 'halt' in sent  # 자세 일을 끊고 몸을 그 자리에
    assert h.hub.owner is None and h.hub.session.core.latch


# ---------------------------------------------------------------- 다섯 마디 · Runner 전체 흐름

def runner_io(h, pcm, hooks=None, folder=None):
    io = sound.Recorded([])
    clock = Clock()
    box = {}

    def chunks():
        for n, i in enumerate(range(0, len(pcm), 3200)):
            if box['r'].worker is not None:
                box['r'].worker.join(10)
            if hooks and n in hooks:
                hooks[n](io)
            clock.t += 0.1
            yield pcm[i:i + 3200]
        if box['r'].worker is not None:
            box['r'].worker.join(10)
    io.chunks = chunks
    io.pcms = []
    io.play = lambda p: (io.played.append(len(p)), io.pcms.append(p))
    return io, clock, box


def run_voice(h, texts, results, *, hooks=None, folder=None, pcm=None, act=None):
    pcm = pcm if pcm is not None else (quiet(1) + b''.join(tone(0.6) + quiet(0.8) for _ in texts) + quiet(1))
    relay = fake_relay(list(results))
    io, clock, box = runner_io(h, pcm, hooks)
    flow = Flow(scripted_local(texts), NAMES, now=clock)
    with LoopThread() as loop:
        r = box['r'] = Runner(io, flow, relay, act or actor(h), loop, now=clock,
                              replies=sound.Replies(folder) if folder else None)
        r.run()
    return r, io, relay


def commands(r):
    return [o for k, o in r.log if k == 'command']


def test_stop_without_wake_word(h):
    r, _, relay = run_voice(h, ['멈춰'], [])
    assert relay.sent == [] and commands(r) == ['stopped'] and h.hub.session.core.latch


@pytest.mark.parametrize('said, result, check', [
    ('앞으로 가', FORWARD, lambda v: v[0] > 0 and v[2] == 0),
    ('돌아', TURN_AROUND, lambda v: v[0] == 0 and v[2] > 0),
])
def test_wake_then_drive_command(h, said, result, check):
    r, _, relay = run_voice(h, ['헤이 풋홀드', said], [result])
    assert [k for k, _ in r.log] == ['wake', 'command'] and commands(r) == ['done']
    assert len(relay.sent) == 1
    assert moved(h) and all(check(v) for v in moved(h))
    assert h.hub.owner is None and not h.hub.session.core.latch


@pytest.mark.parametrize('said', ['앉아', '엎드려'])
def test_wake_then_sit(h, said):
    sent = posture_hub(h)
    r, _, _ = run_voice(h, ['헤이 풋홀드', said], [sit(said)], act=lying_actor(h, sent))
    assert commands(r) == ['done'] and sent == ['stand_down'] and not moved(h)


@pytest.mark.parametrize('said, result', [('앞으로 가', FORWARD), ('돌아', TURN_AROUND), ('앉아', sit('앉아')),
                                          ('엎드려', sit('엎드려'))])
def test_no_motion_while_latched(h, said, result):
    sent = posture_hub(h)
    h.hub.stop(cause='user_stop')
    before = len(h.outputs)
    r, _, _ = run_voice(h, ['헤이 풋홀드', said], [result], act=lying_actor(h, sent))
    assert commands(r) == ['latched'] and not moved(h, before) and sent == [] and h.hub.owner is None


def test_one_breath_command(h):
    r, _, relay = run_voice(h, ['헤이 풋홀드 앞으로 가'], [FORWARD])
    assert commands(r) == ['done'] and len(relay.sent) == 1


# ---------------------------------------------------------------- 「풋홀드, 준비됐습니다」 · 알림 말

def cue_folder(tmp_path):
    """알림 말 파일 (길이로 어느 것인지 가린다)."""
    lengths = {'ready': 0.31, 'cue-policy': 0.32, 'cue-stop': 0.33, 'cue-mission': 0.34, 'stopped': 0.35, 'wake': 0.36}
    for name, sec in lengths.items():
        (tmp_path / f'{name}.wav').write_bytes(sound.to_wav(tone(sec)))
    return str(tmp_path), {name: len(tone(sec)) for name, sec in lengths.items()}


def said_cues(io, sizes):
    names = {v: k for k, v in sizes.items()}
    return [names.get(n, n) for n in io.played]


def test_ready_said_once_even_after_reconnects(h, tmp_path):
    folder, sizes = cue_folder(tmp_path)
    pcm = quiet(4)

    def stale(_):  # 로봇 상태가 끊겼다가 (재시작 · 다시 붙음) 다시 들어옴
        h.clock.t += STATE_STALE + 1

    def back(_):
        h.state(False)
        h.hub.tick()

    def ws_reconnect(_):  # 서버 · 폰 연결이 다시 붙음 (Session.connect 는 잠금: 사람 STOP 아님)
        h.hub._emit(h.hub.session.connect())
    r, io, _ = run_voice(h, [], [], folder=folder, pcm=pcm,
                         hooks={5: stale, 10: back, 15: ws_reconnect, 20: back})
    assert said_cues(io, sizes) == ['ready']
    assert r.cue_log == ['ready']


def test_ready_waits_for_the_robot(h, tmp_path):
    folder, sizes = cue_folder(tmp_path)
    h.clock.t += STATE_STALE + 1  # 아직 로봇 상태 없음 (끊김)
    seen = {}

    def check(io):
        seen['before'] = list(io.played)
        h.state(False)
        h.hub.tick()
    r, io, _ = run_voice(h, [], [], folder=folder, pcm=quiet(2), hooks={8: check})
    assert seen['before'] == [] and said_cues(io, sizes) == ['ready']


def test_app_stop_says_stop(h, tmp_path):
    folder, sizes = cue_folder(tmp_path)
    r, io, _ = run_voice(h, [], [], folder=folder, pcm=quiet(2),
                         hooks={10: lambda _: h.hub.stop(cause='user_stop')})
    assert said_cues(io, sizes) == ['ready', 'cue-stop']


def test_voice_stop_does_not_repeat_the_stop_cue(h, tmp_path):
    # 말로 한 「멈춰」: 대답 (stopped) 하나만, 알림 말 cue-stop 은 다시 내지 않음
    folder, sizes = cue_folder(tmp_path)
    r, io, _ = run_voice(h, ['멈춰'], [], folder=folder)
    assert commands(r) == ['stopped']
    assert 'cue-stop' not in said_cues(io, sizes) and said_cues(io, sizes).count('stopped') == 1


def test_agent_lock_is_not_a_spoken_stop(h, tmp_path):
    folder, sizes = cue_folder(tmp_path)
    r, io, _ = run_voice(h, [], [], folder=folder, pcm=quiet(2),
                         hooks={10: lambda _: h.hub._emit(h.hub.session.connect())})
    assert said_cues(io, sizes) == ['ready']


class CueActor:
    """Runner 가 보는 수만 흉내 (정책 · 임무 바뀜)."""

    def __init__(self, frames):
        self.frames, self.i = frames, 0

    def cues(self):
        frame = self.frames[min(self.i, len(self.frames) - 1)]
        self.i += 1
        return frame

    def mark(self):
        return ('m',)


def frame(**kw):
    return {'ready': True, 'policy': False, 'latch': False, 'cause': None, 'run': False, **kw}


def test_policy_and_mission_cues(tmp_path):
    folder, sizes = cue_folder(tmp_path)
    frames = ([frame()] * 3 + [frame(policy=True)] * 3 + [frame(policy=True, run=True)] * 3
              + [frame(policy=False, run=True)] * 2 + [frame(policy=True, run=True)] * 3)
    io = sound.Recorded([])
    io.chunks = lambda: iter([quiet(0.1)] * len(frames))
    clock = Clock()
    r = Runner(io, Flow(scripted_local([]), NAMES, now=clock), fake_relay([]), CueActor(frames), None,
               now=clock, replies=sound.Replies(folder))
    for chunk in io.chunks():
        clock.t += 0.1
        r.feed(chunk)
    # 정책이 잠깐 꺼졌다 다시 켜진 것 (10 s 안) 은 다시 말하지 않는다
    assert said_cues(io, sizes) == ['ready', 'cue-policy', 'cue-mission']


def test_missing_cue_audio_is_a_logged_noop(h, caplog):
    caplog.set_level('INFO', logger='foothold.voice')
    r, io, _ = run_voice(h, [], [], pcm=quiet(1))
    assert io.played == [] and r.cue_log == ['ready']
    assert any('no sound file' in m for m in caplog.messages)
